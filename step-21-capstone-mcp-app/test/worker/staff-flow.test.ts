import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";
import { seedCompany, sqlAs } from "./db-seed";

/**
 * The staff side of the client's rules, tested through the real server the way Claude calls it:
 *  - a staff member records a sale and receives an order; the stock changes and no money is anywhere in what comes back,
 *  - "2 pieces" of something counted in boxes is stopped before anything is written,
 *  - an order is submitted only after the person types its number, and the answer says nothing was sent to the supplier,
 *  - what a staff member (or anyone) cannot do: there is no tool to change a rate or delete an entry, and the database
 *    role the server uses is not allowed to either. The last two are written as what they are: not supported, not "forbidden by role".
 */
type R = { isError?: boolean; content?: { text: string }[]; structuredContent?: Record<string, any> };
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const raw = async (who: Connection, name: string, args: Record<string, unknown> = {}) =>
  (await (await mcpRequest(who.token, "tools/call", { name, arguments: args }, name)).json()) as JsonRpcResponse<R>;
const text = (r: JsonRpcResponse<R>) => r.result?.content?.map((c) => c.text).join("\n") ?? r.error?.message ?? "";
const data = (r: JsonRpcResponse<R>) => r.result?.structuredContent as Record<string, any>;
/** Everything a response carries, text and structured data, as one string, to look for money words in. */
const everything = (r: JsonRpcResponse<R>) => text(r) + JSON.stringify(r.result?.structuredContent ?? {});
const MONEY = /unit_cost|"amount"|"total"|stock_value|open_order_value|profit|margin/i;

let admin: Connection;
let staff: Connection;
beforeAll(async () => {
  admin = await connect(unique("flow-admin"));
  await seedCompany(admin.orgId);
  const person = await connect(unique("flow-staff"));
  await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, \'member\', ?4)')
    .bind(crypto.randomUUID(), admin.orgId, person.userId, Date.now())
    .run();
  staff = await connect(person.email, { signIn: true, orgId: admin.orgId });
});
const onHand = async (who: Connection, sku: string) => data(await raw(who, "get_product", { sku })).product.on_hand as number;

describe("staff records a sale and receives an order", () => {
  it("a sale changes the quantity, the unit is in the answer, and there is no money in it", async () => {
    const before = await onHand(staff, "STP-STD-01");
    const r = await raw(staff, "record_stock_movement", { sku: "STP-STD-01", reason: "sale", quantity: 4, unit_said: "pieces" });
    expect(r.result?.isError).toBeFalsy();
    expect(data(r)).toMatchObject({ sku: "STP-STD-01", unit: "pcs", qty_change: -4, on_hand_before: before, on_hand_after: before - 4 });
    expect(text(r)).toContain("pcs");
    expect(everything(r)).not.toMatch(MONEY);
    expect(await onHand(staff, "STP-STD-01")).toBe(before - 4);
  });

  it("the admin makes and submits an order, the staff member receives it: stock goes up by the ordered quantity, and nothing in the answer has a price", async () => {
    const po = data(await raw(admin, "create_purchase_order", { supplier: "Lahore Office Traders", lines: [{ sku: "CLP-BDR-50", quantity: 40 }] }));
    const asked = await raw(admin, "submit_purchase_order", { po_no: po.po_no });
    await raw(admin, "submit_purchase_order", { po_no: po.po_no, confirmation_token: asked.result!.structuredContent!.confirmation_token, confirmation_text: po.po_no });
    const before = await onHand(staff, "CLP-BDR-50");
    const received = await raw(staff, "receive_purchase_order", { po_no: po.po_no });
    expect(received.result?.isError).toBeFalsy();
    expect(data(received).status).toBe("received");
    expect(await onHand(staff, "CLP-BDR-50")).toBe(before + 40);
    expect(everything(received)).not.toMatch(MONEY);
    // The unit is in the order lines, text and data, so the two agree.
    expect(data(received).lines[0]).toMatchObject({ sku: "CLP-BDR-50", quantity: 40, unit: "box" });
    expect(text(received)).toMatch(/40 \| box/);
  });

  it("the lists a staff member can open carry no money anywhere, and every quantity comes with its unit", async () => {
    for (const [name, args] of [["list_products", { limit: 50 }], ["suggest_reorder", {}], ["list_purchase_orders", {}], ["show_inventory_dashboard", { title: "Stock", panels: ["kpis", "low_stock", "open_orders", "top_sellers"] }]] as const) {
      const r = await raw(staff, name, { ...args });
      expect(r.result?.isError, name).toBeFalsy();
      expect(everything(r), name).not.toMatch(MONEY);
    }
    const low = data(await raw(staff, "show_inventory_dashboard", { title: "Stock", panels: ["low_stock"] })).low_stock as { unit?: string }[];
    expect(low.length).toBeGreaterThan(0);
    expect(low.every((l) => typeof l.unit === "string" && l.unit.length > 0)).toBe(true);
    const groups = data(await raw(staff, "suggest_reorder")).groups as { lines: { unit?: string }[] }[];
    expect(groups.flatMap((g) => g.lines).every((l) => typeof l.unit === "string" && l.unit.length > 0)).toBe(true);
    // The written answer carries the unit too: "box", "ream" and so on appear next to the numbers.
    expect(text(await raw(staff, "suggest_reorder"))).toMatch(/\| (box|pack|ream|set|pcs|roll) \|/);
  });
});

describe("pieces and boxes are not the same, and nothing is written until the person says which", () => {
  it("2 pieces of something counted in boxes is stopped, and the stock does not change", async () => {
    const before = await onHand(staff, "PEN-BK-10"); // counted in boxes
    const r = await raw(staff, "record_stock_movement", { sku: "PEN-BK-10", reason: "damaged", quantity: 2, unit_said: "pieces" });
    expect(r.result?.isError).toBe(true);
    expect(text(r)).toMatch(/counted in box, but the quantity was given in pieces\. Nothing was recorded/);
    expect(await onHand(staff, "PEN-BK-10")).toBe(before);
  });

  it("once the person says boxes, it is recorded; 'pieces' for something counted in pieces is fine", async () => {
    const before = await onHand(staff, "PEN-BK-10");
    const ok = await raw(staff, "record_stock_movement", { sku: "PEN-BK-10", reason: "damaged", quantity: 2, unit_said: "boxes", note: "2 boxes broken" });
    expect(ok.result?.isError).toBeFalsy();
    expect(await onHand(staff, "PEN-BK-10")).toBe(before - 2);
    expect((await raw(staff, "record_stock_movement", { sku: "STP-STD-01", reason: "sale", quantity: 1, unit_said: "pieces" })).result?.isError).toBeFalsy();
  });
});

describe("the final order is the owner's: only an admin submits, and only after typing the order number", () => {
  const status = async (poNo: string) => data(await raw(admin, "get_purchase_order", { po_no: poNo })).status as string;
  const newDraft = async (who: Connection, sku: string) =>
    data(await raw(who, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku, quantity: 10 }] })).po_no as string;

  it("1. staff + the correct order number as confirmation: access denied and the order stays a draft (approval limit 0, so no limit)", async () => {
    expect((await raw(admin, "update_company_settings", { po_approval_limit: 0 })).result?.isError).toBeFalsy();
    const po = await newDraft(staff, "BIN-DSK-OR"); // staff made it, so staff knows its number
    // Plain call: refused before any question is asked.
    const plain = await raw(staff, "submit_purchase_order", { po_no: po });
    expect(plain.result?.isError).toBe(true);
    expect(text(plain)).toMatch(/Forbidden \(403\): submitting a purchase order is only for company admins/);
    // Staff holding a confirmation token the admin got for this very order, and typing the right number: still refused.
    const adminToken = (await raw(admin, "submit_purchase_order", { po_no: po })).result!.structuredContent!.confirmation_token as string;
    const stolen = await raw(staff, "submit_purchase_order", { po_no: po, confirmation_token: adminToken, confirmation_text: po });
    expect(stolen.result?.isError).toBe(true);
    expect(text(stolen)).toMatch(/Forbidden \(403\)/);
    // Staff with a made-up token and the right number: refused too.
    const made = await raw(staff, "submit_purchase_order", { po_no: po, confirmation_token: "x".repeat(40), confirmation_text: po });
    expect(made.result?.isError).toBe(true);
    expect(await status(po)).toBe("draft");
  });

  it("2. admin + missing or wrong confirmation: nothing is submitted", async () => {
    const po = await newDraft(admin, "BAG-PLY-L");
    const asked = await raw(admin, "submit_purchase_order", { po_no: po });
    expect(asked.result?.structuredContent).toMatchObject({ needs_confirmation: true, expect: po });
    expect(await status(po)).toBe("draft"); // missing: the first call only asks
    const token = asked.result!.structuredContent!.confirmation_token as string;
    const wrong = await raw(admin, "submit_purchase_order", { po_no: po, confirmation_token: token, confirmation_text: "yes" });
    expect(wrong.result?.isError).toBe(true);
    expect(await status(po)).toBe("draft"); // wrong word
    const noToken = await raw(admin, "submit_purchase_order", { po_no: po, confirmation_text: po });
    expect(noToken.result?.structuredContent).toMatchObject({ needs_confirmation: true }); // the word alone is not enough, a token is asked for again
    expect(await status(po)).toBe("draft");
    // A confirmation given for one order can't submit another.
    const other = await newDraft(admin, "BAG-PLY-S");
    const replay = await raw(admin, "submit_purchase_order", { po_no: other, confirmation_token: token, confirmation_text: po });
    expect(replay.result?.isError).toBe(true);
    expect(await status(other)).toBe("draft");
  });

  it("3. admin + the correct order number: submitted, and the answer says nothing was sent to the supplier", async () => {
    const po = await newDraft(staff, "BIN-DSK-OR");
    const token = (await raw(admin, "submit_purchase_order", { po_no: po })).result!.structuredContent!.confirmation_token as string;
    const done = await raw(admin, "submit_purchase_order", { po_no: po, confirmation_token: token, confirmation_text: po });
    expect(data(done).status).toBe("submitted");
    expect(text(done)).toMatch(/Order ka status submitted hua; supplier ko message nahi bheja gaya/);
    expect(text(done)).not.toMatch(/has been sent to the supplier|bheja gaya hai/i);
    expect(await status(po)).toBe("submitted");
  });
});

describe("changing a rate or deleting an entry: what is really supported", () => {
  it("there is NO tool to change a rate, edit a product or delete an entry (unsupported for everyone, admin included)", async () => {
    const res = (await (await mcpRequest(staff.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string }[] }>;
    const names = res.result!.tools.map((t) => t.name);
    expect(names.filter((n) => /update_product|set_rate|set_price|edit_product|delete|remove_(entry|movement|product)|update_supplier/.test(n))).toEqual([]);
  });

  it("the database role the server uses can't update or delete an entry, or change a rate, even if some tool tried (checked as the connector, RLS on)", async () => {
    const attempt = async (sql: string) => sqlAs(admin.orgId, sql, [admin.orgId], "shared", "write").then(() => "allowed", (e: Error) => (/permission denied/i.test(String(e.message)) ? "permission denied" : String(e.message)));
    expect(await attempt("UPDATE stock_movements SET qty_change = qty_change WHERE org_id = $1")).toBe("permission denied");
    expect(await attempt("DELETE FROM stock_movements WHERE org_id = $1")).toBe("permission denied");
    expect(await attempt("UPDATE products SET unit_cost = 1 WHERE org_id = $1")).toBe("permission denied");
    expect(await attempt("UPDATE products SET reorder_point = 1 WHERE org_id = $1")).toBe("permission denied");
    expect(await attempt("UPDATE suppliers SET name = name WHERE org_id = $1")).toBe("permission denied");
  });

  it("a staff member can't change the company's rules either (approval limit), and a count correction is the only way to take stock down by hand: it leaves a row, it does not erase one", async () => {
    const r = await raw(staff, "update_company_settings", { po_approval_limit: 1 });
    expect(r.result?.isError).toBe(true);
    expect(text(r)).toMatch(/Forbidden \(403\)/);
    const rowsBefore = (await sqlAs<{ n: number }>(admin.orgId, "SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1", [admin.orgId]))[0]!.n;
    await raw(staff, "record_stock_movement", { sku: "HDM-XX", reason: "adjustment", quantity: -1, unit_said: "none" });
    await raw(staff, "record_stock_movement", { sku: "STP-STD-01", reason: "adjustment", quantity: -1, unit_said: "none" });
    const rowsAfter = (await sqlAs<{ n: number }>(admin.orgId, "SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1", [admin.orgId]))[0]!.n;
    expect(rowsAfter).toBe(rowsBefore + 1); // one new row (the second call), none removed
  });
});

describe("what the dashboard widget draws", () => {
  it("the served dashboard widget has a unit column for the low-stock table, and the data carries a unit on every row", async () => {
    const uri = "ui://stockroom/inventory-dashboard.v2.html";
    const read = (await (await mcpRequest(admin.token, "resources/read", { uri }, uri)).json()) as JsonRpcResponse<{ contents: { text: string }[] }>;
    const html = read.result!.contents[0]!.text;
    expect(html).toMatch(/`sku`,`name`,`unit`,`on_hand`,`on_order`,`reorder_point`/);
    const r = await raw(admin, "show_inventory_dashboard", { panels: ["low_stock"], title: "Low stock" });
    const rows = (r.result!.structuredContent as { low_stock: { unit?: string }[] }).low_stock;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.unit).toBeTruthy();
  });
});
