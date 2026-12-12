import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { confirmedCall, connect, mcpRequest, type Connection, type JsonRpcResponse, callTool } from "./helpers";
import { seedCompany, sqlAs } from "./db-seed";

/**
 * The client (a building-material shop) wants purchase rates, what the stock is worth and what an order costs to be
 * seen by the owner only. These tests call every tool that can return money, once as a staff member and once as the
 * admin, and look at what really came back: the structured result AND the text the model reads. Hiding a column on a
 * screen would not pass: the numbers must not be in the response at all.
 */
type R = { isError?: boolean; content?: { text: string }[]; structuredContent?: Record<string, any> };
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const call = (who: Connection, name: string, args: Record<string, unknown> = {}) => callTool<R>(who.token, name, args);
const text = (r: JsonRpcResponse<R>) => r.result?.content?.map((c) => c.text).join("\n") ?? r.error?.message ?? "";
const data = (r: JsonRpcResponse<R>) => r.result?.structuredContent as Record<string, any>;

const MONEY_KEYS = ["unit_cost", "amount", "total", "stock_value", "open_order_value"];
const MONEY_WORDS = /unit_cost|\bamount|\btotal|worth|\bcost|\bvalue|approval limit of/i;

/** Every key anywhere inside a structured result. */
function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, into));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) (into.add(k), keysOf(v, into));
  return into;
}
/** Fails if a money key is in the structured result or a money word is in the text. */
function expectNoMoney(label: string, r: JsonRpcResponse<R>) {
  const keys = keysOf(r.result?.structuredContent ?? {});
  for (const k of MONEY_KEYS) expect(keys.has(k), `${label}: structured result has "${k}"`).toBe(false);
  expect(text(r), `${label}: text`).not.toMatch(MONEY_WORDS);
  // The two numbers behind the seeded A3 paper order (100 reams at 1450) must not appear either.
  expect(JSON.stringify(r.result ?? {}), `${label}: the order's price`).not.toMatch(/145000|145,000|\b1450\b/);
}

let admin: Connection;
let member: Connection;
async function freshCompany() {
  admin = await connect(unique("money-admin"));
  await seedCompany(admin.orgId);
  const person = await connect(unique("money-member"));
  await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, \'member\', ?4)')
    .bind(crypto.randomUUID(), admin.orgId, person.userId, Date.now())
    .run();
  member = await connect(person.email, { signIn: true, orgId: admin.orgId });
}

describe("staff never receive purchase rates, stock value or order totals", () => {
  beforeAll(freshCompany);

  it("list_products, get_product and suggest_reorder carry quantities only for a member, and money for the admin", async () => {
    for (const [name, args] of [["list_products", { limit: 50 }], ["get_product", { sku: "PAP-A3-80" }], ["suggest_reorder", {}]] as const) {
      expectNoMoney(`member ${name}`, await call(member, name, args));
    }
    // The quantities are still there: staff can do their job.
    const stock = data(await call(member, "list_products", { limit: 3 }));
    expect(stock.products[0]).toMatchObject({ sku: expect.any(String), on_hand: expect.any(Number), reorder_point: expect.any(Number), low: expect.any(Boolean) });
    expect(data(await call(member, "suggest_reorder", {})).groups[0].lines[0].quantity).toBeGreaterThan(0);
    // Positive control: the same calls as the admin do show the money (so the test is really looking at something).
    const a = data(await call(admin, "list_products", { limit: 50 }));
    expect(a.matching.stock_value).toBeGreaterThan(0);
    expect(a.products[0].unit_cost).toBeGreaterThan(0);
    expect(data(await call(admin, "get_product", { sku: "PAP-A3-80" })).product.unit_cost).toBe(1450);
    const reorder = data(await call(admin, "suggest_reorder", {}));
    expect(reorder.total).toBeGreaterThan(0);
    expect(reorder.groups[0].lines[0].amount).toBeGreaterThan(0);
  });

  it("purchase orders: a member can create, view, list, submit and receive them, and never sees a price or total", async () => {
    // Give the company a limit, so a member's error message is also checked for numbers.
    expect((await call(admin, "update_company_settings", { po_approval_limit: 10_000 })).result?.isError).toBeFalsy();

    const big = await call(member, "create_purchase_order", { supplier: "Karachi Paper Mills", lines: [{ sku: "PAP-A3-80", quantity: 100 }] });
    expect(big.result?.isError).toBeFalsy();
    expectNoMoney("member create_purchase_order", big);
    const bigNo = data(big).po_no as string;
    expect(data(big).lines[0]).toMatchObject({ sku: "PAP-A3-80", quantity: 100 });

    const refused = await call(member, "submit_purchase_order", { po_no: bigNo });
    expect(refused.result?.isError).toBe(true);
    expect(text(refused)).toMatch(/Forbidden \(403\): submitting a purchase order is only for company admins/);
    expectNoMoney("member submit refused", refused);

    expectNoMoney("member get_purchase_order", await call(member, "get_purchase_order", { po_no: bigNo }));
    expectNoMoney("member list_purchase_orders", await call(member, "list_purchase_orders", { limit: 50 }));
    // The list still says which orders exist and how many lines they have.
    expect(data(await call(member, "list_purchase_orders", { limit: 50 })).orders[0]).toMatchObject({ po_no: expect.any(String), status: expect.any(String), lines: expect.any(Number) });

    const small = data(await call(member, "create_purchase_order", { supplier: "Karachi Paper Mills", lines: [{ sku: "PAP-PH-46", quantity: 5 }] }));
    // Not even a small one: the owner submits every order (the member is refused, and the admin submits it).
    const smallRefused = await call(member, "submit_purchase_order", { po_no: small.po_no });
    expect(smallRefused.result?.isError).toBe(true);
    expectNoMoney("member submit small refused", smallRefused);
    expect(data(await call(admin, "submit_purchase_order", { po_no: small.po_no })).status).toBe("submitted");
    const received = await call(member, "receive_purchase_order", { po_no: small.po_no });
    expect(received.result?.isError).toBeFalsy();
    expectNoMoney("member receive", received);

    // The admin, same order: prices and the total are there, and the admin can submit the big one.
    const seen = data(await call(admin, "get_purchase_order", { po_no: bigNo }));
    expect(seen.total).toBe(145_000);
    expect(seen.lines[0]).toMatchObject({ unit_cost: 1450, amount: 145_000 });
    expect((await call(admin, "list_purchase_orders", { limit: 50 })).result?.structuredContent?.orders[0].total).toBeGreaterThan(0);
    expect(data(await call(admin, "submit_purchase_order", { po_no: bigNo })).status).toBe("submitted");
    await call(admin, "update_company_settings", { po_approval_limit: 0 });
  });

  it("the confirmation to cancel an order does not tell a member what it costs, but tells the admin", async () => {
    const draft = data(await call(member, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku: "BIN-DSK-OR", quantity: 30 }] }));
    const asked = await call(member, "cancel_purchase_order", { po_no: draft.po_no });
    expect(asked.result?.structuredContent).toMatchObject({ needs_confirmation: true });
    expectNoMoney("member cancel question", asked);
    const done = await confirmedCall<R>(member.token, "cancel_purchase_order", { po_no: draft.po_no }, draft.po_no);
    expectNoMoney("member cancel done", done.second as JsonRpcResponse<R>);

    const other = data(await call(admin, "create_purchase_order", { supplier: "Faisalabad Plastics", lines: [{ sku: "BIN-DSK-OR", quantity: 30 }] }));
    const adminAsked = await call(admin, "cancel_purchase_order", { po_no: other.po_no });
    expect(JSON.stringify(adminAsked.result)).toMatch(/total \d/);
  });

  it("the dashboard leaves out stock value, value on order and order totals for a member, and keeps every count", async () => {
    // A submitted order exists (the seeded PO-1001), so the open_orders panel has a row.
    const m = await call(member, "show_inventory_dashboard", { title: "Stock", panels: ["kpis", "low_stock", "top_sellers", "open_orders"] });
    expect(m.result?.isError).toBeFalsy();
    expectNoMoney("member dashboard", m);
    expect(data(m).kpis).toMatchObject({ products: expect.any(Number), low_stock: expect.any(Number), open_orders: expect.any(Number) });
    expect(data(m).open_orders.length).toBeGreaterThan(0);
    expect(data(m).low_stock.length).toBeGreaterThan(0);

    const a = data(await call(admin, "show_inventory_dashboard", { title: "Stock", panels: ["kpis", "open_orders"] }));
    expect(a.kpis.stock_value).toBeGreaterThan(0);
    expect(a.kpis.open_order_value).toBeGreaterThan(0);
    expect(a.open_orders[0].total).toBeGreaterThan(0);
  });

  it("every tool in the tool list was checked: a new tool that returns money has to be added here", async () => {
    const res = (await (await mcpRequest(member.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; outputSchema?: unknown }[] }>;
    // A tool whose output can hold a money key, found from its own output schema (not from this file).
    const withMoney = res.result!.tools
      .filter((t) => MONEY_KEYS.some((k) => JSON.stringify(t.outputSchema ?? {}).includes(`"${k}"`)))
      .map((t) => t.name)
      .sort();
    expect(withMoney).toEqual([
      "cancel_purchase_order", "create_purchase_order", "get_product", "get_purchase_order", "list_products",
      "list_purchase_orders", "receive_purchase_order", "show_inventory_dashboard", "submit_purchase_order", "suggest_reorder",
    ]);
  });

  it("the guard is the role on the server: a member who was promoted sees the money on the next call", async () => {
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'admin\' WHERE "userId" = ?1 AND "organizationId" = ?2').bind(member.userId, admin.orgId).run();
    const promoted = data(await call(member, "get_product", { sku: "PAP-A3-80" }));
    expect(promoted.product.unit_cost).toBe(1450);
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1 AND "organizationId" = ?2').bind(member.userId, admin.orgId).run();
    expectNoMoney("demoted again", await call(member, "get_product", { sku: "PAP-A3-80" }));
  });
});

describe("broken goods are their own reason", () => {
  beforeAll(freshCompany);
  const onHand = async (who: Connection, sku: string) => data(await call(who, "get_product", { sku })).product.on_hand as number;

  it("a staff member records damaged units: stock goes down, the movement says damaged, who and why are kept, and an audit row is written", async () => {
    const before = await onHand(member, "STP-STD-01");
    const r = await call(member, "record_stock_movement", { sku: "STP-STD-01", reason: "damaged", quantity: 3, note: "bags torn in the rain" });
    expect(r.result?.isError).toBeFalsy();
    expect(data(r)).toMatchObject({ reason: "damaged", qty_change: -3, on_hand_before: before, on_hand_after: before - 3 });
    expect(await onHand(member, "STP-STD-01")).toBe(before - 3);

    // What was really written: its own reason, the person, the note.
    const [row] = await sqlAs<{ reason: string; qty_change: number; created_by: string; note: string }>(
      admin.orgId,
      "SELECT m.reason, m.qty_change, m.created_by, m.note FROM stock_movements m JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id WHERE m.org_id = $1 AND p.sku = 'STP-STD-01' AND m.reason = 'damaged'",
      [admin.orgId],
    );
    expect(row).toMatchObject({ reason: "damaged", qty_change: -3, created_by: member.userId, note: "bags torn in the rain" });

    // It shows in the product's history, for staff and for the admin.
    for (const who of [member, admin]) {
      const movements = data(await call(who, "get_product", { sku: "STP-STD-01" })).movements as { reason: string; qty_change: number; note: string | null }[];
      expect(movements).toContainEqual(expect.objectContaining({ reason: "damaged", qty_change: -3, note: "bags torn in the rain" }));
    }

    // The audit log (admin only) names the tool, the SKU and the quantity, never the free text.
    const log = (data(await call(admin, "read_audit_log", { limit: 50 })).entries as { tool: string; outcome: string; detail: string | null; user_id: string }[]).filter((e) => e.tool === "record_stock_movement");
    expect(log).toContainEqual(expect.objectContaining({ outcome: "done", detail: "damaged STP-STD-01 -3", user_id: member.userId }));
    expect(JSON.stringify(log)).not.toMatch(/torn in the rain/);
  });

  it("damaged is not a sale: it does not count in the weekly sales", async () => {
    const weekly = async () => JSON.stringify(data(await call(admin, "show_inventory_dashboard", { title: "Sales", panels: ["weekly_sales", "top_sellers"] })));
    const before = await weekly();
    expect((await call(member, "record_stock_movement", { sku: "CBL-ETH-5", reason: "damaged", quantity: 2 })).result?.isError).toBeFalsy();
    expect(await weekly()).toBe(before);
  });

  it("refuses more than is on hand, a negative number, and zero, and records nothing", async () => {
    const stock = await onHand(member, "HLT-YL-06");
    const tooMany = await call(member, "record_stock_movement", { sku: "HLT-YL-06", reason: "damaged", quantity: stock + 1 });
    expect(tooMany.result?.isError).toBe(true);
    expect(text(tooMany)).toMatch(new RegExp(`Only ${stock} of HLT-YL-06 are on hand`));
    const negative = await call(member, "record_stock_movement", { sku: "HLT-YL-06", reason: "damaged", quantity: -1 });
    expect(negative.result?.isError).toBe(true);
    expect(text(negative)).toMatch(/units damaged/);
    expect((await call(member, "record_stock_movement", { sku: "HLT-YL-06", reason: "damaged", quantity: 0 })).result?.isError).toBe(true);
    expect(await onHand(member, "HLT-YL-06")).toBe(stock);
  });

  it("the database itself refuses a damaged movement that adds stock, and nobody can edit or delete a damaged record", async () => {
    const [prod] = await sqlAs<{ product_id: number }>(admin.orgId, "SELECT product_id FROM products WHERE org_id = $1 AND sku = 'STP-STD-01'", [admin.orgId]);
    await expect(
      sqlAs(admin.orgId, "INSERT INTO stock_movements (org_id, product_id, qty_change, reason, created_by) VALUES ($1, $2, 5, 'damaged', 'test')", [admin.orgId, prod!.product_id], "shared", "write"),
    ).rejects.toThrow();
    await expect(sqlAs(admin.orgId, "UPDATE stock_movements SET qty_change = -1 WHERE org_id = $1 AND reason = 'damaged'", [admin.orgId], "shared", "write")).rejects.toThrow();
    await expect(sqlAs(admin.orgId, "DELETE FROM stock_movements WHERE org_id = $1 AND reason = 'damaged'", [admin.orgId], "shared", "write")).rejects.toThrow();
  });

  it("the tool says what the new reason is for, so the model uses it for broken goods and not for a count correction", async () => {
    const res = (await (await mcpRequest(admin.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; description: string; inputSchema: { properties: { reason: { enum: string[] } } } }[] }>;
    const tool = res.result!.tools.find((t) => t.name === "record_stock_movement")!;
    expect(tool.inputSchema.properties.reason.enum).toEqual(["sale", "return", "adjustment", "damaged"]);
    expect(tool.description).toMatch(/damaged .*broken, torn or spoiled/);
  });
});
