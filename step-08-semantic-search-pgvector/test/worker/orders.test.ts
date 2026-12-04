import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type OrderRow = { order_no: string; order_date: string; customer: string; items: number; total: number };

let me: Connection;

async function call(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}
const sc = (r: JsonRpcResponse<ToolResult>) => r.result?.structuredContent as Record<string, unknown>;
const text = (r: JsonRpcResponse<ToolResult>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";
const isError = (r: JsonRpcResponse<ToolResult>) => Boolean(r.result?.isError ?? r.error);

beforeAll(async () => {
  me = await connect(`orders-${crypto.randomUUID()}@example.com`);
  await seedCompany(me.orgId);
});

describe("list_orders", () => {
  it("pages through every order once, newest first, with a cursor", async () => {
    const seen: OrderRow[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await call(me, "list_orders", { limit: 50, ...(cursor ? { cursor } : {}) });
      const page = sc(r) as { orders: OrderRow[]; matching: { orders: number }; nextCursor: string | null };
      expect(page.matching.orders).toBe(203);
      seen.push(...page.orders);
      cursor = page.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(5); // 50 + 50 + 50 + 50 + 3
    expect(seen).toHaveLength(203);
    expect(new Set(seen.map((o) => o.order_no)).size).toBe(203);
    const dates = seen.map((o) => o.order_date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("filters by dates, customer and product, and totals what matches", async () => {
    const r = await call(me, "list_orders", { from: "2026-11-01", to: "2026-11-30", customer: "mehran", product: "a4 paper" });
    const page = sc(r) as { orders: OrderRow[]; matching: { orders: number; total: number } };
    expect(page.orders.length).toBe(page.matching.orders);
    for (const o of page.orders) {
      expect(o.customer).toBe("Mehran Stationers");
      expect(o.order_date >= "2026-11-01").toBe(true);
    }
    expect(text(r)).toContain("matching orders");
  });

  it("treats % and _ in a search as plain text", async () => {
    const page = sc(await call(me, "list_orders", { customer: "%" })) as { matching: { orders: number } };
    expect(page.matching.orders).toBe(0);
  });

  it("refuses a made-up cursor with a clear message", async () => {
    const r = await call(me, "list_orders", { cursor: "not-a-cursor" });
    expect(isError(r)).toBe(true);
    expect(text(r)).toContain("cursor isn't valid");
  });
});

describe("get_sales_summary", () => {
  it.each([
    ["month", 12, ["month", "orders", "revenue"]],
    ["product", 10, ["product", "category", "units", "orders", "revenue"]],
    ["customer", 10, ["customer", "city", "orders", "revenue"]],
  ] as const)("groups by %s", async (by, rows, columns) => {
    const s = sc(await call(me, "get_sales_summary", { by })) as {
      totals: { orders: number; revenue: number };
      rows: Record<string, unknown>[];
      moreGroups: number;
      columns: string[];
    };
    expect(s.totals).toMatchObject({ orders: 203, revenue: 4869800 });
    expect(s.rows).toHaveLength(rows);
    expect(s.columns).toEqual(columns);
    if (by !== "month") expect(s.moreGroups).toBeGreaterThan(0);
  });

  it("limits to a period", async () => {
    const s = sc(await call(me, "get_sales_summary", { by: "month", from: "2026-11-01", to: "2026-11-30" })) as { rows: { month: string }[] };
    expect(s.rows.map((r) => r.month)).toEqual(["2026-11"]);
  });
});

describe("create_order", () => {
  it("saves the order and its lines together, at today's list prices, with the next order number", async () => {
    const r = await call(me, "create_order", {
      customer: "mehran stationers",
      items: [
        { product: "A4 copy paper (ream)", quantity: 10 },
        { product: "usb-c cable 1m", quantity: 4 },
      ],
      order_date: "2026-11-30",
    });
    expect(isError(r)).toBe(false);
    expect(sc(r)).toEqual({
      order_no: "SO-1204",
      order_date: "2026-11-30",
      customer: "Mehran Stationers",
      city: "Karachi",
      items: [
        { product: "A4 copy paper (ream)", quantity: 10, unit_price: 1600, amount: 16000 },
        { product: "USB-C cable 1m", quantity: 4, unit_price: 450, amount: 1800 },
      ],
      total: 17800,
    });
    const first = sc(await call(me, "list_orders", { limit: 1 })) as { orders: OrderRow[]; matching: { orders: number } };
    expect(first.orders[0]).toMatchObject({ order_no: "SO-1204", items: 2, total: 17800 });
    expect(first.matching.orders).toBe(204);
  });

  it.each([
    [{ customer: "Nobody Ltd", items: [{ product: "Wireless mouse", quantity: 1 }] }, /No customer called "Nobody Ltd"/],
    [{ customer: "Mehran", items: [{ product: "Wireless mouse", quantity: 1 }] }, /Did you mean: Mehran Stationers/],
    [{ customer: "Quetta Corner", items: [{ product: "Wireless keyboard", quantity: 1 }] }, /No product called "Wireless keyboard".*Wireless mouse/],
    [{ customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }, { product: "wireless mouse", quantity: 2 }] }, /listed twice/],
    [{ customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }], order_date: "2099-01-01" }, /in the future/],
  ])("refuses %j with a message the user can act on", async (args, message) => {
    const before = (sc(await call(me, "list_orders", { limit: 1 })) as { matching: { orders: number } }).matching.orders;
    const r = await call(me, "create_order", args);
    expect(isError(r)).toBe(true);
    expect(text(r)).toMatch(message);
    // Nothing half-saved: the order count didn't move.
    const after = (sc(await call(me, "list_orders", { limit: 1 })) as { matching: { orders: number } }).matching.orders;
    expect(after).toBe(before);
  });

  it.each([
    [{ customer: "Quetta Corner", items: [] }],
    [{ customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 0 }] }],
    [{ customer: "", items: [{ product: "Wireless mouse", quantity: 1 }] }],
  ])("refuses invalid input %j before touching the database", async (args) => {
    expect(isError(await call(me, "create_order", args))).toBe(true);
  });

  it("rolls back the whole order when a later line fails", async () => {
    const before = (sc(await call(me, "list_orders", { limit: 1 })) as { matching: { orders: number } }).matching.orders;
    const r = await call(me, "create_order", {
      customer: "Quetta Corner",
      items: [{ product: "Wireless mouse", quantity: 1 }, { product: "No such thing", quantity: 1 }],
    });
    expect(isError(r)).toBe(true);
    expect((sc(await call(me, "list_orders", { limit: 1 })) as { matching: { orders: number } }).matching.orders).toBe(before);
  });
});

describe("the next page from the text alone", () => {
  it("puts the cursor in the text, because some clients show the model only the text", async () => {
    const r = await call(me, "list_orders", { limit: 10 });
    const cursor = (sc(r) as { nextCursor: string }).nextCursor;
    expect(text(r)).toContain(`cursor "${cursor}"`);
  });
});
