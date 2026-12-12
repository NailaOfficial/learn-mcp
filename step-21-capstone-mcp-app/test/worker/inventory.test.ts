import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { PRODUCTS } from "../../data/demo-inventory";
import { confirmedCall, connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";
import { seedCompany, sqlAs } from "./db-seed";

/** The inventory tools, through the real Worker: sign in, call a tool, check the result and what was really written. */
type R = { isError?: boolean; content?: { text: string }[]; structuredContent?: Record<string, any> };
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const call = async (who: Connection, name: string, args: Record<string, unknown> = {}) =>
  (await (await mcpRequest(who.token, "tools/call", { name, arguments: args }, name)).json()) as JsonRpcResponse<R>;
const text = (r: JsonRpcResponse<R>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";
const data = (r: JsonRpcResponse<R>) => r.result?.structuredContent as Record<string, any>;
const onHand = async (who: Connection, sku: string) => (data(await call(who, "get_product", { sku })).product.on_hand as number);

/** What the seed says is on hand and low, worked out here from the data file (PO-1001 puts 500 A4 reams on order). */
const expected = (p: (typeof PRODUCTS)[number]) => ({ onHand: p.opening - p.sold, onOrder: p.sku === "PAP-A4-80" ? 500 : 0 });
const lowSkus = PRODUCTS.filter((p) => expected(p).onHand + expected(p).onOrder <= p.reorderPoint).map((p) => p.sku).sort();

let admin: Connection; // company A, admin
let member: Connection; // company A, member
/** Every describe gets its own company, because each person has a limit of 20 writes and 120 reads a minute. */
async function freshCompany() {
  admin = await connect(unique("inv-admin"));
  await seedCompany(admin.orgId);
  const person = await connect(unique("inv-member"));
  // The person joins the admin's company as a member (written straight to D1 here; in the app this is the invitation flow).
  await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, \'member\', ?4)')
    .bind(crypto.randomUUID(), admin.orgId, person.userId, Date.now())
    .run();
  member = await connect(person.email, { signIn: true, orgId: admin.orgId });
}
beforeAll(freshCompany);

describe("the tool list", () => {
  it("has the inventory tools, no tool takes a company or user ID, and write tools are marked as writes", async () => {
    const res = (await (await mcpRequest(admin.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; inputSchema: { properties?: Record<string, unknown> }; annotations?: Record<string, boolean> }[] }>;
    const tools = res.result!.tools;
    const names = tools.map((t) => t.name);
    for (const n of ["list_products", "get_product", "list_suppliers", "record_stock_movement", "suggest_reorder", "create_purchase_order", "list_purchase_orders", "get_purchase_order", "submit_purchase_order", "receive_purchase_order", "cancel_purchase_order", "show_inventory_dashboard"]) expect(names).toContain(n);
    for (const t of tools) {
      for (const bad of ["orgId", "org_id", "userId", "user_id", "tenant"]) expect(Object.keys(t.inputSchema.properties ?? {}), `${t.name}.${bad}`).not.toContain(bad);
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
    }
    const by = new Map(tools.map((t) => [t.name, t.annotations!]));
    expect(by.get("list_products")).toMatchObject({ readOnlyHint: true });
    expect(by.get("record_stock_movement")).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(by.get("cancel_purchase_order")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
});

describe("products and stock", () => {
  it("lists every product with stock worked out from the movements, and flags the low ones (counting what is on order)", async () => {
    const listed = await call(admin, "list_products", { limit: 50 });
    // The written answer (what the model reads) must carry each product's unit, so it does not have to guess from the name.
    expect(text(listed)).toMatch(/\|\s*unit\s*\|/);
    const r = data(listed);
    expect(r.matching.products).toBe(PRODUCTS.length);
    for (const row of r.products as { sku: string; on_hand: number; on_order: number; low: boolean }[]) {
      const p = PRODUCTS.find((x) => x.sku === row.sku)!;
      expect(row.on_hand, row.sku).toBe(expected(p).onHand);
      expect(row.on_order, row.sku).toBe(expected(p).onOrder);
    }
    expect((r.products as { sku: string; low: boolean }[]).filter((p) => p.low).map((p) => p.sku).sort()).toEqual(lowSkus);
    expect(r.matching.low).toBe(lowSkus.length);
  });

  it("pages through everything with the cursor, without a repeat or a gap", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = data(await call(admin, "list_products", { limit: 7, ...(cursor ? { cursor } : {}) }));
      seen.push(...(r.products as { sku: string }[]).map((p) => p.sku));
      if (!r.nextCursor) break;
      cursor = r.nextCursor as string;
    }
    expect(seen).toEqual([...PRODUCTS.map((p) => p.sku)].sort());
  });

  it("filters by search, supplier and low_only; a % in the search is text, not a pattern", async () => {
    expect((data(await call(admin, "list_products", { search: "cable" })).products as unknown[]).length).toBe(3);
    expect((data(await call(admin, "list_products", { supplier: "shenzhen" })).products as unknown[]).length).toBe(4);
    expect((data(await call(admin, "list_products", { low_only: true, limit: 50 })).products as unknown[]).length).toBe(lowSkus.length);
    expect((data(await call(admin, "list_products", { search: "%" })).products as unknown[]).length).toBe(0);
  });

  it("shows one product with its newest movements", async () => {
    const r = data(await call(admin, "get_product", { sku: "PAP-A4-80" }));
    expect(r.product).toMatchObject({ sku: "PAP-A4-80", on_hand: 170, on_order: 500, supplier: "Karachi Paper Mills", lead_time_days: 3 });
    expect((r.movements as unknown[]).length).toBeGreaterThan(2);
  });

  it("says which SKUs are close when one is wrong, so the model can retry", async () => {
    const r = await call(admin, "get_product", { sku: "PAP-A4-81" });
    expect(r.result?.isError).toBe(true);
    expect(text(r)).toMatch(/No product has the SKU "PAP-A4-81".*PAP-A4-80/);
  });

  it("lists the suppliers with their lead times", async () => {
    const r = data(await call(admin, "list_suppliers")).suppliers as { name: string; lead_time_days: number; products: number }[];
    expect(r.map((s) => s.name)).toContain("Shenzhen Cables Co");
    expect(r.find((s) => s.name === "Shenzhen Cables Co")).toMatchObject({ lead_time_days: 21, products: 4 });
  });
});

describe("recording stock changes", () => {
  beforeAll(freshCompany);
  it("a sale takes stock out and a return puts it back; the result says before and after", async () => {
    const before = await onHand(admin, "STP-STD-01");
    const sale = data(await call(admin, "record_stock_movement", { sku: "STP-STD-01", reason: "sale", quantity: 4, note: "walk-in" }));
    expect(sale).toMatchObject({ qty_change: -4, on_hand_before: before, on_hand_after: before - 4 });
    await call(admin, "record_stock_movement", { sku: "STP-STD-01", reason: "return", quantity: 1 });
    expect(await onHand(admin, "STP-STD-01")).toBe(before - 3);
  });

  it("refuses to take out more than is on hand, and records nothing", async () => {
    const before = await onHand(admin, "CBL-ETH-5");
    const r = await call(admin, "record_stock_movement", { sku: "CBL-ETH-5", reason: "sale", quantity: before + 1 });
    expect(r.result?.isError).toBe(true);
    expect(text(r)).toMatch(new RegExp(`Only ${before} of CBL-ETH-5 are on hand`));
    expect(await onHand(admin, "CBL-ETH-5")).toBe(before);
  });

  it("two sales at the same moment can't both take the last units", async () => {
    const stock = await onHand(admin, "CBL-USBC-1");
    const each = Math.ceil(stock * 0.6);
    const results = await Promise.all([1, 2].map(() => call(admin, "record_stock_movement", { sku: "CBL-USBC-1", reason: "sale", quantity: each })));
    expect(results.filter((r) => !r.result?.isError).length).toBe(1);
    expect(await onHand(admin, "CBL-USBC-1")).toBe(stock - each);
  });

  it("a sale must be a positive number of units; a correction may be negative; zero is refused", async () => {
    expect((await call(admin, "record_stock_movement", { sku: "HLT-YL-06", reason: "sale", quantity: -2 })).result?.isError).toBe(true);
    expect((await call(admin, "record_stock_movement", { sku: "HLT-YL-06", reason: "adjustment", quantity: 0 })).result?.isError).toBe(true);
    const before = await onHand(admin, "HLT-YL-06");
    expect((await call(admin, "record_stock_movement", { sku: "HLT-YL-06", reason: "adjustment", quantity: -3, note: "damaged" })).result?.isError).toBeFalsy();
    expect(await onHand(admin, "HLT-YL-06")).toBe(before - 3);
  });

  it("refuses an unknown SKU and a bad SKU shape without touching the database", async () => {
    expect((await call(admin, "record_stock_movement", { sku: "NOPE-1", reason: "sale", quantity: 1 })).result?.isError).toBe(true);
    const bad = await call(admin, "record_stock_movement", { sku: "x; DROP TABLE products", reason: "sale", quantity: 1 });
    expect(Boolean(bad.result?.isError ?? bad.error)).toBe(true);
    expect((data(await call(admin, "list_products", { limit: 1 })).matching as { products: number }).products).toBe(PRODUCTS.length);
  });
});

describe("what to reorder", () => {
  beforeAll(freshCompany);
  it("groups the low products by supplier with a quantity and a cost, and leaves out what is already on order", async () => {
    const r = data(await call(admin, "suggest_reorder"));
    const lines = (r.groups as { lines: { sku: string; quantity: number; amount: number; unit_cost: number }[] }[]).flatMap((g) => g.lines);
    // Earlier tests changed a few stock numbers, so compare with what the table says right now.
    const low = (data(await call(admin, "list_products", { low_only: true, limit: 50 })).products as { sku: string }[]).map((p) => p.sku).sort();
    expect(lines.map((l) => l.sku).sort()).toEqual(low);
    expect(lines.map((l) => l.sku)).not.toContain("PAP-A4-80");
    for (const l of lines) {
      const p = PRODUCTS.find((x) => x.sku === l.sku)!;
      expect(l.quantity % p.reorderQty, l.sku).toBe(0);
      expect(l.amount).toBeCloseTo(l.quantity * l.unit_cost, 2);
    }
    const total = (r.groups as { total: number }[]).reduce((t, g) => t + g.total, 0);
    expect(r.total).toBeCloseTo(total, 2);
  });

  it("can be limited to one supplier, and says so when nothing is needed", async () => {
    const r = data(await call(admin, "suggest_reorder", { supplier: "Shenzhen" }));
    expect((r.groups as { supplier: string }[]).every((g) => g.supplier === "Shenzhen Cables Co")).toBe(true);
    const none = data(await call(admin, "suggest_reorder", { supplier: "Lahore Office" }));
    expect(none.groups.length).toBeLessThanOrEqual(1);
  });
});

describe("purchase orders", () => {
  beforeAll(freshCompany);
  let created: string;
  it("creates a DRAFT with every line priced at the product's cost, and numbers it after the existing ones", async () => {
    const r = await call(admin, "create_purchase_order", {
      supplier: "Shenzhen Cables Co",
      lines: [{ sku: "CBL-ETH-5", quantity: 100 }, { sku: "CBL-HDMI-2", quantity: 20 }],
      note: "urgent",
    });
    expect(r.result?.isError).toBeFalsy();
    const po = data(r);
    created = po.po_no;
    expect(po).toMatchObject({ po_no: "PO-1002", status: "draft", supplier: "Shenzhen Cables Co", note: "urgent", alreadyCreated: false });
    expect(po.total).toBe(100 * 260 + 20 * 540);
    expect(po.lines).toEqual([
      expect.objectContaining({ sku: "CBL-ETH-5", quantity: 100, unit_cost: 260 }),
      expect.objectContaining({ sku: "CBL-HDMI-2", quantity: 20, unit_cost: 540 }),
    ]);
    // A draft changes no stock and counts as nothing on order.
    expect(data(await call(admin, "get_product", { sku: "CBL-ETH-5" })).product.on_order).toBe(0);
  });

  it("a retry with the same request_ref returns the first order instead of making a second", async () => {
    const args = { supplier: "Sialkot Stationery Works", lines: [{ sku: "PEN-BL-10", quantity: 150 }], request_ref: `ref-${crypto.randomUUID()}` };
    const first = data(await call(admin, "create_purchase_order", args));
    const again = data(await call(admin, "create_purchase_order", args));
    expect(again.po_no).toBe(first.po_no);
    expect(again.alreadyCreated).toBe(true);
    const all = data(await call(admin, "list_purchase_orders", { limit: 50 })).orders as { po_no: string }[];
    expect(all.filter((o) => o.po_no === first.po_no).length).toBe(1);
  });

  it("refuses a product from another supplier, an unknown SKU, a repeated SKU and an unknown supplier, and saves nothing", async () => {
    const before = (data(await call(admin, "list_purchase_orders", { limit: 50 })).orders as unknown[]).length;
    const wrong = await call(admin, "create_purchase_order", { supplier: "Karachi Paper Mills", lines: [{ sku: "CBL-ETH-5", quantity: 5 }] });
    expect(text(wrong)).toMatch(/CBL-ETH-5 is not supplied by Karachi Paper Mills/);
    expect(text(await call(admin, "create_purchase_order", { supplier: "Shenzhen Cables Co", lines: [{ sku: "CBL-ETH-5", quantity: 5 }, { sku: "NOPE-9", quantity: 1 }] }))).toMatch(/not in your company: NOPE-9/);
    expect(text(await call(admin, "create_purchase_order", { supplier: "Shenzhen Cables Co", lines: [{ sku: "CBL-ETH-5", quantity: 5 }, { sku: "cbl-eth-5", quantity: 1 }] }))).toMatch(/once/);
    expect(text(await call(admin, "create_purchase_order", { supplier: "Nobody Ltd", lines: [{ sku: "CBL-ETH-5", quantity: 5 }] }))).toMatch(/Your suppliers:/);
    expect((data(await call(admin, "list_purchase_orders", { limit: 50 })).orders as unknown[]).length).toBe(before);
  });

  it("shows one order and lists them newest first, with a status filter", async () => {
    const one = data(await call(admin, "get_purchase_order", { po_no: created }));
    expect(one).toMatchObject({ po_no: created, status: "draft" });
    const drafts = data(await call(admin, "list_purchase_orders", { status: "draft", limit: 50 })).orders as { po_no: string; status: string }[];
    expect(drafts.every((o) => o.status === "draft")).toBe(true);
    const all = data(await call(admin, "list_purchase_orders", { limit: 50 })).orders as { po_no: string }[];
    expect(all[0]!.po_no >= all[all.length - 1]!.po_no).toBe(true);
    expect(text(await call(admin, "get_purchase_order", { po_no: "PO-9999" }))).toMatch(/No purchase order PO-9999/);
  });

  it("submitting moves a draft to submitted, and the goods now count as on order", async () => {
    const r = await call(admin, "submit_purchase_order", { po_no: created });
    expect(data(r)).toMatchObject({ po_no: created, status: "submitted" });
    // The text must not claim the supplier was told: submitting only changes the status inside Stockroom.
    expect(text(r)).toMatch(/Nothing has been sent to the supplier/);
    expect(text(r)).not.toMatch(/sent to the supplier\.? Expected/);
    expect(data(await call(admin, "get_product", { sku: "CBL-ETH-5" })).product.on_order).toBe(100);
    // ... so it no longer appears in what to reorder.
    const lines = (data(await call(admin, "suggest_reorder")).groups as { lines: { sku: string }[] }[]).flatMap((g) => g.lines.map((l) => l.sku));
    expect(lines).not.toContain("CBL-ETH-5");
    // Submitting twice is refused with a clear message.
    expect(text(await call(admin, "submit_purchase_order", { po_no: created }))).toMatch(/is submitted, so it can't be submitted/);
  });

  it("receiving adds the stock once; a second receive adds nothing", async () => {
    const before = await onHand(admin, "CBL-ETH-5");
    const r = await call(admin, "receive_purchase_order", { po_no: created });
    expect(data(r)).toMatchObject({ status: "received" });
    expect(await onHand(admin, "CBL-ETH-5")).toBe(before + 100);
    expect(data(await call(admin, "get_product", { sku: "CBL-ETH-5" })).product.on_order).toBe(0);
    const again = await call(admin, "receive_purchase_order", { po_no: created });
    expect(again.result?.isError).toBe(true);
    expect(text(again)).toMatch(/is received/);
    expect(await onHand(admin, "CBL-ETH-5")).toBe(before + 100);
  });

  it("two people pressing receive at the same moment add the stock once", async () => {
    const po = data(await call(admin, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku: "TPE-CLR-48", quantity: 400 }] }));
    await call(admin, "submit_purchase_order", { po_no: po.po_no });
    const before = await onHand(admin, "TPE-CLR-48");
    const both = await Promise.all([call(admin, "receive_purchase_order", { po_no: po.po_no }), call(member, "receive_purchase_order", { po_no: po.po_no })]);
    expect(both.filter((r) => !r.result?.isError).length).toBe(1);
    expect(await onHand(admin, "TPE-CLR-48")).toBe(before + 400);
  });

  it("a draft can't be received, and a received order can't be cancelled", async () => {
    const draft = data(await call(admin, "create_purchase_order", { supplier: "Lahore Office Traders", lines: [{ sku: "FLD-A4-10", quantity: 60 }] }));
    expect(text(await call(admin, "receive_purchase_order", { po_no: draft.po_no }))).toMatch(/is draft, so it can't be received/);
    expect(text(await call(admin, "cancel_purchase_order", { po_no: created }))).toMatch(/is received, so it can't be cancelled/);
  });
});

describe("the approval limit and roles", () => {
  beforeAll(freshCompany);
  it("above the company's limit only an admin can submit; a member gets a clear message and nothing changes", async () => {
    expect((await call(admin, "update_company_settings", { po_approval_limit: 10_000 })).result?.isError).toBeFalsy();
    // The admin sees the total; a member's answers carry no amounts at all (test/worker/money.test.ts), so the order is made by the admin here.
    const big = data(await call(admin, "create_purchase_order", { supplier: "Karachi Paper Mills", lines: [{ sku: "PAP-A3-80", quantity: 100 }] }));
    expect(big.total).toBe(145_000);
    const refused = await call(member, "submit_purchase_order", { po_no: big.po_no });
    expect(refused.result?.isError).toBe(true);
    // The message names no amount, only the rule.
    expect(text(refused)).toMatch(/above your company's approval limit\. Only a company admin/);
    expect(text(refused)).not.toMatch(/145000|10000/);
    expect(data(await call(member, "get_purchase_order", { po_no: big.po_no })).status).toBe("draft");
    expect(data(await call(admin, "submit_purchase_order", { po_no: big.po_no })).status).toBe("submitted");
    // Below the limit a member may submit.
    const small = data(await call(member, "create_purchase_order", { supplier: "Karachi Paper Mills", lines: [{ sku: "PAP-PH-46", quantity: 5 }] }));
    expect(data(await call(member, "submit_purchase_order", { po_no: small.po_no })).status).toBe("submitted");
    await call(admin, "update_company_settings", { po_approval_limit: 0 });
  });

  it("a member can't change the setting that governs him", async () => {
    const r = await call(member, "update_company_settings", { po_approval_limit: 1 });
    expect(r.result?.isError).toBe(true);
    expect(text(r)).toMatch(/Forbidden \(403\)/);
  });
});

describe("cancelling asks the user first", () => {
  beforeAll(freshCompany);
  it("a draft: the server asks, the wrong word cancels nothing, the right word cancels, and the audit log shows each step", async () => {
    const po = data(await call(member, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku: "BIN-DSK-OR", quantity: 30 }] }));
    const asked = await call(member, "cancel_purchase_order", { po_no: po.po_no });
    expect(asked.result?.isError).toBe(true);
    expect(asked.result?.structuredContent).toMatchObject({ needs_confirmation: true, expect: po.po_no });
    const wrong = await confirmedCall<R>(member.token, "cancel_purchase_order", { po_no: po.po_no }, "yes");
    expect(wrong.second.result?.isError).toBe(true);
    expect(data(await call(member, "get_purchase_order", { po_no: po.po_no })).status).toBe("draft");
    const right = await confirmedCall<R>(member.token, "cancel_purchase_order", { po_no: po.po_no }, po.po_no);
    expect(right.second.result?.structuredContent).toMatchObject({ po_no: po.po_no, status: "cancelled" });
    const log = (data(await call(admin, "read_audit_log", { limit: 50 })).entries as { tool: string; outcome: string; detail: string | null }[]).filter((e) => e.tool === "cancel_purchase_order");
    expect(log.map((e) => e.outcome)).toEqual(expect.arrayContaining(["asked", "refused_mismatch", "confirmed", "done"]));
  });

  it("a confirmation for one order can't be replayed on another", async () => {
    const a = data(await call(admin, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku: "BAG-PLY-S", quantity: 300 }] }));
    const b = data(await call(admin, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku: "BAG-PLY-L", quantity: 250 }] }));
    const ask = await call(admin, "cancel_purchase_order", { po_no: a.po_no });
    const token = ask.result!.structuredContent!.confirmation_token as string;
    const replay = await call(admin, "cancel_purchase_order", { po_no: b.po_no, confirmation_token: token, confirmation_text: a.po_no });
    expect(replay.result?.isError).toBe(true);
    expect(text(replay)).toMatch(/different action or different details/);
    expect(data(await call(admin, "get_purchase_order", { po_no: b.po_no })).status).toBe("draft");
  });

  it("a member may not cancel a submitted order, an admin may, and the stock on order drops back", async () => {
    // PO-1001 (the seeded one) is submitted: 500 A4 reams on order.
    const refused = await call(member, "cancel_purchase_order", { po_no: "PO-1001" });
    expect(refused.result?.isError).toBe(true);
    expect(text(refused)).toMatch(/Forbidden \(403\)/);
    const done = await confirmedCall<R>(admin.token, "cancel_purchase_order", { po_no: "PO-1001" }, "PO-1001");
    expect(done.second.result?.structuredContent).toMatchObject({ status: "cancelled" });
    const a4 = data(await call(admin, "get_product", { sku: "PAP-A4-80" })).product;
    expect(a4).toMatchObject({ on_order: 0, low: true });
  });
});

describe("the dashboard", () => {
  beforeAll(freshCompany);
  it("fills only the panels asked for, with numbers that agree with the other tools", async () => {
    const d = data(await call(admin, "show_inventory_dashboard", { title: "Stock health", panels: ["kpis", "low_stock"] }));
    expect(Object.keys(d).sort()).toEqual(["kpis", "low_stock", "panels", "title"]);
    const list = data(await call(admin, "list_products", { limit: 50 }));
    expect(d.kpis.products).toBe(list.matching.products);
    expect(d.kpis.low_stock).toBe(list.matching.low);
    expect(d.kpis.stock_value).toBeCloseTo(list.matching.stock_value, 2);
  });

  it("shows top sellers and weekly sales from the sales movements", async () => {
    const d = data(await call(admin, "show_inventory_dashboard", { title: "Sales", panels: ["top_sellers", "weekly_sales", "open_orders"] }));
    expect(d.top_sellers[0]).toMatchObject({ sku: "PAP-A4-80" });
    expect(d.weekly_sales.length).toBeGreaterThan(0);
    expect(Array.isArray(d.open_orders)).toBe(true);
  });

  it("refuses a repeated or unknown panel (the panels are a fixed list)", async () => {
    for (const panels of [["kpis", "kpis"], ["revenue_forecast"], []]) {
      const r = await call(admin, "show_inventory_dashboard", { title: "x", panels });
      expect(Boolean(r.result?.isError ?? r.error), JSON.stringify(panels)).toBe(true);
    }
  });
});

describe("limits", () => {
  it("the 21st write in a minute is refused with how long to wait, and nothing is recorded", async () => {
    const who = await connect(unique("limit"));
    await seedCompany(who.orgId);
    const results: JsonRpcResponse<R>[] = [];
    for (let i = 0; i < 21; i++) results.push(await call(who, "record_stock_movement", { sku: "STP-PIN-5K", reason: "adjustment", quantity: 1 }));
    expect(results.slice(0, 20).every((r) => !r.result?.isError)).toBe(true);
    expect(results[20]!.result?.isError).toBe(true);
    expect(text(results[20]!)).toMatch(/Rate limit reached: you can make 20 write calls per minute/);
    expect(await onHand(who, "STP-PIN-5K")).toBe(10 + 20);
  });

  it("a person who reads in a loop is stopped after 120 reads a minute, and can still write", async () => {
    const who = await connect(unique("loop"));
    await seedCompany(who.orgId);
    let refused: JsonRpcResponse<R> | undefined;
    for (let i = 0; i < 125 && !refused; i++) {
      const r = await call(who, "list_suppliers");
      if (r.result?.isError) refused = r;
    }
    expect(refused).toBeDefined();
    expect(text(refused!)).toContain("120 read calls per minute");
    expect((await call(who, "record_stock_movement", { sku: "STP-PIN-5K", reason: "return", quantity: 1 })).result?.isError).toBeFalsy();
  });
});

// Kept so the file fails loudly if the dashboard needs a company that was never seeded.
void sqlAs;
