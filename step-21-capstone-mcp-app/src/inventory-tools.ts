import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { recordAudit } from "./audit";
import { ConfirmFields, confirm } from "./confirm";
import type { Db } from "./db";
import {
  InputProblem,
  PANELS,
  PANEL_HELP,
  buildDashboard,
  cancelPo,
  createPo,
  dashboardText,
  getPo,
  getProduct,
  listPos,
  listProducts,
  listSuppliers,
  receivePo,
  recordMovement,
  submitPo,
  suggestReorder,
} from "./inventory";
import { canSeeMoney, dashboardFor, groupsFor, poFor, poPageFor, stockPageFor, stockRowFor, type PoView } from "./money";
import { READ_ONLY, checkWriteLimit, databaseError, forbidden, inputProblem, table } from "./server";
import type { TenantContext } from "./tenant";
import { WIDGET_URI } from "./widgets";

/**
 * The Stockroom Inventory tools. None takes a company or user ID: the company is the one in the verified
 * tenant context, every query runs inside db.forTenant, and the SQL is fixed (src/inventory.ts).
 * Reads show stock, reorder suggestions and purchase orders. Writes: record a stock change, and the life of a
 * purchase order (draft, submit, receive, cancel). Cancel is the one that can't be undone, so it asks the user.
 */
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
/** Same call, same result: nothing more happens the second time (a status that is already there is refused with a clear message). */
const WRITE_ONCE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const Sku = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/, "a SKU like PAP-A4-80").describe("The product's SKU, e.g. PAP-A4-80.");
const PoNo = z.string().trim().regex(/^PO-\d{1,8}$/, "a purchase order number like PO-1001").describe("The purchase order number, e.g. PO-1001.");
const Status = z.enum(["draft", "submitted", "received", "cancelled"]);

const StockRowSchema = z.object({
  sku: z.string(), name: z.string(), unit: z.string(), supplier: z.string(), unit_cost: z.number().optional(), reorder_point: z.number(), reorder_qty: z.number(),
  on_hand: z.number(), on_order: z.number(), low: z.boolean(), lead_time_days: z.number(),
});
const PoSchema = z.object({
  po_no: z.string(), status: Status, supplier: z.string(), supplier_email: z.string(), lead_time_days: z.number(), note: z.string().nullable(),
  created_at: z.string(), submitted_at: z.string().nullable(), closed_at: z.string().nullable(),
  lines: z.array(z.object({ sku: z.string(), name: z.string(), unit: z.string(), quantity: z.number(), unit_cost: z.number().optional(), amount: z.number().optional() })),
  total: z.number().optional(),
});

/** The text of an order. The money columns appear only when the order still has them (src/money.ts removed them for staff). */
const poText = (po: PoView) =>
  `${po.po_no} to ${po.supplier} (${po.status}), created ${po.created_at}${po.total !== undefined ? `, total ${po.total}` : ""}:\n` +
  table(po.lines.some((l) => l.unit_cost !== undefined) ? ["sku", "name", "quantity", "unit", "unit_cost", "amount"] : ["sku", "name", "quantity", "unit"], po.lines);

export function registerInventoryTools(server: McpServer, ctx: TenantContext, db: Db) {
  const orgId = ctx.orgId;
  const role = ctx.role;
  const by = { userId: ctx.userId, requestId: ctx.requestId };
  const failed = (error: unknown) => (error instanceof InputProblem ? inputProblem(error) : databaseError(error));

  registerAppTool(
    server,
    "list_products",
    {
      title: "List products and stock",
      _meta: { ui: { resourceUri: WIDGET_URI.stock } },
      description:
        "Show your company's products with the stock on hand, what is already on order from suppliers, the reorder point and whether the product is low (on hand plus on order is at or under the reorder point), as a table (an interactive widget with a Load more button), sorted by SKU. " +
        "Optional filters: search (part of the name or SKU), supplier (part of the supplier's name), low_only (only products that need reordering). Returns up to limit products (default 20) with totals for everything that matches. " +
        "If nextCursor is not null there are more: call again with the same filters and cursor set to it. Use suggest_reorder to plan orders and show_inventory_dashboard for a summary.",
      inputSchema: z.object({
        search: z.string().trim().min(1).max(100).optional().describe("Part of the product name or SKU, e.g. paper."),
        supplier: z.string().trim().min(1).max(100).optional().describe("Part of the supplier's name, e.g. Karachi."),
        low_only: z.boolean().default(false).describe("true: only products at or under their reorder point."),
        limit: z.number().int().min(1).max(50).default(20).describe("Products per page, 1 to 50."),
        cursor: z.string().min(1).max(64).optional().describe("nextCursor from the previous page; leave out for the first page."),
      }),
      outputSchema: z.object({
        products: z.array(StockRowSchema),
        matching: z.object({ products: z.number(), low: z.number(), stock_value: z.number().optional() }),
        nextCursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async ({ search, supplier, low_only, limit, cursor }) => {
      try {
        const page = stockPageFor(role, await db.forTenant(orgId, "read", (tx) => listProducts(tx, orgId, { search, supplier, lowOnly: low_only, limit, cursor })));
        const text =
          `${page.matching.products} matching products, ${page.matching.low} low${page.matching.stock_value !== undefined ? `, stock worth ${page.matching.stock_value} for these matching products only` : ""}. This page shows ${page.products.length}` +
          (page.nextCursor ? `; more follow. For the next page call list_products again with the same filters and cursor "${page.nextCursor}".` : "; this is the last page.") +
          "\n" + table(["sku", "name", "unit", "supplier", "on_hand", "on_order", "reorder_point", "low"], page.products, 50);
        return { content: [{ type: "text", text }], structuredContent: page };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "get_product",
    {
      title: "Get a product",
      description: "Show one product by its SKU: stock on hand, on order, reorder rules, usual supplier and its last 10 stock movements (date, reason, change). The cost is shown to admins only. Use it to explain why a number is what it is.",
      inputSchema: z.object({ sku: Sku }),
      outputSchema: z.object({
        product: StockRowSchema,
        movements: z.array(z.object({ moved_at: z.string(), reason: z.string(), qty_change: z.number(), po_no: z.string().nullable(), note: z.string().nullable() })),
      }),
      annotations: READ_ONLY,
    },
    async ({ sku }) => {
      try {
        const full = await db.forTenant(orgId, "read", (tx) => getProduct(tx, orgId, sku));
        const result = { product: stockRowFor(role, full.product), movements: full.movements };
        const p = result.product;
        const text =
          `${p.sku} ${p.name}: ${p.on_hand} ${p.unit} on hand, ${p.on_order} on order, reorder at ${p.reorder_point} (order ${p.reorder_qty}), ${p.unit_cost !== undefined ? `cost ${p.unit_cost}, ` : ""}supplier ${p.supplier} (${p.lead_time_days} days).\nLast movements:\n` +
          table(["moved_at", "reason", "qty_change", "po_no", "note"], result.movements);
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List suppliers",
      description: "List your company's suppliers: name, e-mail, lead time in days (how long an order takes to arrive), how many active products each supplies, and any note about them.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        suppliers: z.array(z.object({ name: z.string(), email: z.string(), lead_time_days: z.number(), note: z.string().nullable(), products: z.number() })),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const suppliers = await db.forTenant(orgId, "read", (tx) => listSuppliers(tx, orgId));
        return { content: [{ type: "text", text: table(["name", "email", "lead_time_days", "products", "note"], suppliers) }], structuredContent: { suppliers } };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "record_stock_movement",
    {
      title: "Record a stock change",
      description:
        "Record a change to one product's stock: reason sale (quantity = units sold, taken out), return (quantity = units that came back, put in), damaged (quantity = units that are broken, torn or spoiled, taken out of stock and kept as their own record, with a short note saying what happened) or adjustment (a signed correction after a stock count: positive adds, negative removes). " +
        "Stock can't go below zero: if the quantity is more than is on hand, nothing is recorded and the error says how many are on hand. Goods from a supplier are NOT recorded here: use receive_purchase_order. " +
        "Only call this when the user clearly asks to record the change; repeat the SKU and quantity back to them first if anything is unclear.",
      inputSchema: z.object({
        sku: Sku,
        reason: z.enum(["sale", "return", "adjustment", "damaged"]).describe("sale takes stock out, return puts it back, damaged takes broken or spoiled units out, adjustment is a signed count correction."),
        quantity: z.number().int().min(-100_000).max(100_000).describe("How many, in the product's own unit (see list_products: pcs, box, ream, pack...). Positive for a sale, return or damaged; signed for an adjustment. Not 0."),
        unit_said: z.string().trim().min(1).max(20).describe("The unit word exactly as the user said it, e.g. 'pieces' or 'boxes'. If the user gave no unit, send 'none'. Do not copy the product's unit here unless the user said it. If it does not match the product's unit nothing is recorded and you must ask the user which they mean."),
        note: z.string().trim().min(1).max(300).optional().describe("A short reason, e.g. 'stock count 5 Dec'."),
      }),
      outputSchema: z.object({ sku: z.string(), unit: z.string(), reason: z.string(), qty_change: z.number(), on_hand_before: z.number(), on_hand_after: z.number() }),
      annotations: WRITE,
    },
    async ({ sku, reason, quantity, unit_said, note }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const r = await db.forTenant(orgId, "write", (tx) => recordMovement(tx, orgId, by, { sku, reason, quantity, note, unitSaid: unit_said.toLowerCase() === "none" ? undefined : unit_said }));
        // Broken goods are a loss the owner wants to be able to trace: besides the movement row (who, when, why) there is an audit row.
        if (reason === "damaged") await recordAudit(db, ctx, "record_stock_movement", "done", `damaged ${sku} ${r.qty_change}`);
        return { content: [{ type: "text", text: `Recorded ${reason} of ${sku}: ${r.qty_change > 0 ? "+" : ""}${r.qty_change} ${r.unit}. On hand ${r.on_hand_before} -> ${r.on_hand_after} ${r.unit}.` }], structuredContent: r };
      } catch (error) {
        return failed(error);
      }
    },
  );

  const GroupSchema = z.object({
    supplier: z.string(), lead_time_days: z.number(), total: z.number().optional(),
    lines: z.array(z.object({ sku: z.string(), name: z.string(), unit: z.string(), on_hand: z.number(), on_order: z.number(), reorder_point: z.number(), quantity: z.number(), unit_cost: z.number().optional(), amount: z.number().optional() })),
  });
  registerAppTool(
    server,
    "suggest_reorder",
    {
      title: "Suggest what to reorder",
      _meta: { ui: { resourceUri: WIDGET_URI.reorder } },
      description:
        "Work out what to reorder: every product whose on hand plus on order is at or under its reorder point, grouped by supplier, with a suggested quantity, the cost (admins only) and the supplier's lead time. Shown as a widget with a button per supplier that creates a DRAFT purchase order. " +
        "Optionally limit it to one supplier. It changes nothing. To make an order call create_purchase_order with the lines of one group, after the user agrees.",
      inputSchema: z.object({ supplier: z.string().trim().min(1).max(100).optional().describe("Part of a supplier's name, to see only that supplier's products.") }),
      outputSchema: z.object({ groups: z.array(GroupSchema), products_to_reorder: z.number(), total: z.number().optional() }),
      annotations: READ_ONLY,
    },
    async ({ supplier }) => {
      try {
        const full = await db.forTenant(orgId, "read", (tx) => suggestReorder(tx, orgId, supplier));
        const count = full.reduce((n, g) => n + g.lines.length, 0);
        const groups = groupsFor(role, full);
        // The grand total exists only for someone who may see money.
        const total = canSeeMoney(role) ? Math.round(full.reduce((t, g) => t + g.total, 0) * 100) / 100 : undefined;
        const columns = canSeeMoney(role) ? ["sku", "name", "unit", "on_hand", "on_order", "reorder_point", "quantity", "amount"] : ["sku", "name", "unit", "on_hand", "on_order", "reorder_point", "quantity"];
        const text = groups.length
          ? `${count} products to reorder from ${groups.length} supplier(s)${total !== undefined ? `, about ${total} in all` : ""}:\n` +
            groups.map((g) => `${g.supplier} (lead time ${g.lead_time_days} days${g.total !== undefined ? `, ${g.total}` : ""}):\n${table(columns, g.lines)}`).join("\n\n")
          : "Nothing needs reordering: every product is above its reorder point.";
        return { content: [{ type: "text", text }], structuredContent: { groups, products_to_reorder: count, ...(total !== undefined ? { total } : {}) } };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create a draft purchase order",
      description:
        "Create a DRAFT purchase order to one supplier with 1 to 30 lines (SKU and quantity). Each line is priced at the product's current cost, and every product must be one this supplier supplies. The order and all its lines are saved together, or nothing is saved. " +
        "A draft sends nothing to the supplier and changes no stock: it must still be submitted with submit_purchase_order. Only call this when the user asks for it or agrees to a suggestion; give the same request_ref if you repeat a call, so it can't make two orders.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(200).describe("The supplier's exact name, e.g. Karachi Paper Mills."),
        lines: z
          .array(z.object({ sku: Sku, quantity: z.number().int().min(1).max(100_000).describe("How many, 1 to 100,000.") }))
          .min(1)
          .max(30)
          .describe("The products to order, each once."),
        note: z.string().trim().min(1).max(500).optional().describe("A note for the order, e.g. 'urgent'."),
        request_ref: z.string().trim().regex(/^[A-Za-z0-9._-]{8,64}$/, "8 to 64 letters, digits, . _ -").optional().describe("A unique reference for this request (e.g. a UUID). Send the same one when retrying."),
      }),
      outputSchema: PoSchema.extend({ alreadyCreated: z.boolean() }),
      annotations: WRITE,
    },
    async ({ supplier, lines, note, request_ref }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const full = await db.forTenant(orgId, "write", (tx) => createPo(tx, orgId, by, { supplier, lines, note, requestRef: request_ref }));
        const po = { ...poFor(role, full), alreadyCreated: full.alreadyCreated };
        const text = (po.alreadyCreated ? "This request was already saved; here is that order. " : "Created draft ") + poText(po) + (po.alreadyCreated ? "" : "\nNothing has been sent to the supplier yet.");
        return { content: [{ type: "text", text }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description:
        "List your company's purchase orders, newest first: number, status (draft, submitted, received, cancelled), supplier, date, number of lines and (for admins) the total. Optional status filter. Returns up to limit orders (default 20); if nextCursor is not null call again with cursor set to it.",
      inputSchema: z.object({
        status: Status.optional().describe("Only orders in this status."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50."),
        cursor: z.string().min(1).max(20).optional().describe("nextCursor from the previous page."),
      }),
      outputSchema: z.object({
        orders: z.array(z.object({ po_no: z.string(), status: Status, supplier: z.string(), created_at: z.string(), lines: z.number(), total: z.number().optional() })),
        nextCursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async ({ status, limit, cursor }) => {
      try {
        const page = poPageFor(role, await db.forTenant(orgId, "read", (tx) => listPos(tx, orgId, { status, limit, cursor })));
        const text = table(canSeeMoney(role) ? ["po_no", "status", "supplier", "created_at", "lines", "total"] : ["po_no", "status", "supplier", "created_at", "lines"], page.orders, 50) + (page.nextCursor ? `\nMore follow: call again with cursor "${page.nextCursor}".` : "");
        return { content: [{ type: "text", text }], structuredContent: page };
      } catch (error) {
        return failed(error);
      }
    },
  );

  registerAppTool(
    server,
    "get_purchase_order",
    {
      title: "Get a purchase order",
      _meta: { ui: { resourceUri: WIDGET_URI.po } },
      description: "Show one purchase order by its number (for example PO-1001) as a card: supplier, status, dates, every line with its quantity (and, for admins, cost and amount) and, for admins, the total.",
      inputSchema: z.object({ po_no: PoNo }),
      outputSchema: PoSchema,
      annotations: READ_ONLY,
    },
    async ({ po_no }) => {
      try {
        const po = poFor(role, await db.forTenant(orgId, "read", (tx) => getPo(tx, orgId, po_no)));
        return { content: [{ type: "text", text: poText(po) }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "submit_purchase_order",
    {
      title: "Submit a purchase order",
      description:
        "Submit a DRAFT purchase order. This only marks it as submitted inside Stockroom and counts it as stock on its way. It does NOT send anything to the supplier: the owner places the order with the supplier themselves. " +
        "Only a company admin (the owner) can submit an order, whatever its total; a member gets a clear 403 and the order stays a draft, so do not retry for them: tell them to ask an admin. " +
        "Only call this when the user asks to submit the order. The server then asks the user to type the order number to approve it; do not answer that for them. A draft is never submitted without that typed approval.",
      inputSchema: z.object({ po_no: PoNo, ...ConfirmFields }),
      outputSchema: PoSchema,
      annotations: WRITE_ONCE,
    },
    async (input, extra) => {
      const { po_no } = input;
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      // The owner submits the final order. A member is turned away first, before any question is asked, so no typed word from anyone can change that.
      if (ctx.role !== "admin") {
        return forbidden("submitting a purchase order");
      }
      try {
        // Ask the person to approve only a draft; any other status falls through to submitPo, which says why it can't be submitted.
        const before = poFor(role, await db.forTenant(orgId, "read", (tx) => getPo(tx, orgId, po_no)));
        if (before.status === "draft") {
          const sure = await confirm({
            who: ctx, db, extra, tool: "submit_purchase_order", args: input, expect: before.po_no,
            summary: `This marks ${before.po_no} to ${before.supplier} as submitted in Stockroom${before.total !== undefined ? ` (total ${before.total})` : ""}. Nothing is sent to the supplier.`,
          });
          if (!sure.proceed) return sure.result;
        }
        // The role is the one looked up for this very request.
        const full = await db.forTenant(orgId, "write", (tx) => submitPo(tx, orgId, ctx.role, po_no));
        const po = poFor(role, full);
        await recordAudit(db, ctx, "submit_purchase_order", "done", po.po_no);
        return {
          content: [{ type: "text", text: `Order ka status submitted hua; supplier ko message nahi bheja gaya. (Submitted in Stockroom only, nothing was sent to ${po.supplier}: place the order with them yourself.) ${poText(po)}\nExpected in about ${po.lead_time_days} days once it is placed.` }],
          structuredContent: po,
        };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive a purchase order",
      description:
        "Mark a SUBMITTED purchase order as received: the goods arrived. Every line is added to the stock in the same step, so the on-hand numbers go up. It can be done once: a second call says the order is already received and adds nothing. Only call this when the user says the goods have arrived.",
      inputSchema: z.object({ po_no: PoNo }),
      outputSchema: PoSchema,
      annotations: WRITE_ONCE,
    },
    async ({ po_no }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const po = poFor(role, await db.forTenant(orgId, "write", (tx) => receivePo(tx, orgId, by, po_no)));
        await recordAudit(db, ctx, "receive_purchase_order", "done", po.po_no);
        return { content: [{ type: "text", text: `Received. Stock was added for ${po.lines.length} product(s). ${poText(po)}` }], structuredContent: po };
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description:
        "Cancel a draft or submitted purchase order. A cancelled order can't be brought back (make a new one), and a received order can't be cancelled. " +
        "Cancelling a SUBMITTED order is for admins only; a member may cancel a draft. The server asks the user to type the order number to confirm; do not answer that for them.",
      inputSchema: z.object({ po_no: PoNo, ...ConfirmFields }),
      outputSchema: PoSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, extra) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const full = await db.forTenant(orgId, "read", (tx) => getPo(tx, orgId, input.po_no));
        const po = poFor(role, full);
        if (po.status === "submitted" && ctx.role !== "admin") return forbidden("cancelling a submitted purchase order");
        if (po.status !== "draft" && po.status !== "submitted") return inputProblem(new InputProblem(`${po.po_no} is ${po.status}, so it can't be cancelled.`));
        const sure = await confirm({
          who: ctx, db, extra, tool: "cancel_purchase_order", args: input, expect: po.po_no,
          summary: `This cancels ${po.po_no} to ${po.supplier} (${po.status}${po.total !== undefined ? `, total ${po.total}` : ""}).`,
        });
        if (!sure.proceed) return sure.result;
        const cancelled = poFor(role, await db.forTenant(orgId, "write", (tx) => cancelPo(tx, orgId, ctx.role, po.po_no)));
        await recordAudit(db, ctx, "cancel_purchase_order", "done", cancelled.po_no);
        return { content: [{ type: "text", text: `Cancelled. ${poText(cancelled)}` }], structuredContent: cancelled };
      } catch (error) {
        return failed(error);
      }
    },
  );

  const DashboardSchema = z.object({
    title: z.string(),
    panels: z.array(z.enum(PANELS)),
    kpis: z.object({ products: z.number(), stock_value: z.number().optional(), low_stock: z.number(), open_orders: z.number(), open_order_value: z.number().optional() }).optional(),
    low_stock: z.array(z.object({ sku: z.string(), name: z.string(), unit: z.string(), on_hand: z.number(), on_order: z.number(), reorder_point: z.number() })).optional(),
    top_sellers: z.array(z.object({ sku: z.string(), name: z.string(), units: z.number() })).optional(),
    open_orders: z.array(z.object({ po_no: z.string(), supplier: z.string(), submitted_at: z.string().nullable(), total: z.number().optional() })).optional(),
    weekly_sales: z.array(z.object({ week: z.string(), units: z.number() })).optional(),
  });
  registerAppTool(
    server,
    "show_inventory_dashboard",
    {
      title: "Inventory dashboard",
      _meta: { ui: { resourceUri: WIDGET_URI.dashboard } },
      description:
        "Show a dashboard (an interactive widget) made of 1 to 4 panels chosen to answer what the user is asking. Pick only the panels the question needs, in the order they should appear. " +
        "Panels: " + PANELS.map((p) => `${p} (${PANEL_HELP[p]})`).join("; ") + ". " +
        "Examples: 'how is stock?' -> kpis + low_stock; 'what is on its way?' -> open_orders; 'what sells?' -> top_sellers + weekly_sales. The panels are fixed and filled from your company's data; you choose which to show, you can't invent new ones.",
      inputSchema: z
        .object({
          title: z.string().min(1).max(80).describe("Short heading, for example 'Stock health this week'."),
          panels: z.array(z.enum(PANELS)).min(1).max(4).describe("Which panels to show, 1 to 4, no repeats."),
        })
        .refine((a) => new Set(a.panels).size === a.panels.length, { message: "panels must not repeat", path: ["panels"] }),
      outputSchema: DashboardSchema,
      annotations: READ_ONLY,
    },
    async ({ title, panels }) => {
      try {
        const dashboard = dashboardFor(role, await db.forTenant(orgId, "read", (tx) => buildDashboard(tx, orgId, title, panels)));
        return { content: [{ type: "text", text: dashboardText(dashboard) }], structuredContent: dashboard };
      } catch (error) {
        return failed(error);
      }
    },
  );
}
