import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * The data matrix at the tool level (book lesson 19.12): company B records an
 * order with an unmistakable quantity, then company A calls every tool. None
 * of A's answers may contain B's order, and A's writes land only in A.
 */
type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

let a: Connection;
let b: Connection;
const MARK = 7777; // quantity only company B ever uses

async function call(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}

beforeAll(async () => {
  a = await connect(`matrix-a-${crypto.randomUUID()}@example.com`);
  b = await connect(`matrix-b-${crypto.randomUUID()}@example.com`);
  await seedCompany(a.orgId);
  await seedCompany(b.orgId);
  const made = await call(b, "create_order", { customer: "Saddar Wholesale", items: [{ product: "Floor cleaner 5L", quantity: MARK }] });
  expect(made.result?.isError).toBeFalsy();
});

const EVERY_TOOL_CALL: [string, Record<string, unknown>][] = [
  ["describe_schema", {}],
  ["list_orders", { limit: 50 }],
  ["list_orders", { customer: "Saddar" }],
  ["list_orders", { product: "Floor cleaner" , limit: 50 }],
  ["get_sales_summary", { by: "month" }],
  ["get_sales_summary", { by: "product", limit: 50 }],
  ["get_sales_summary", { by: "customer", limit: 50 }],
  ["answer_business_question", { question: "largest_orders", limit: 50 }],
  ["answer_business_question", { question: "best_customers", limit: 50 }],
  ["answer_business_question", { question: "average_order_value" }],
  ["compare_designs", { topic: "one_order_customers" }],
];

describe("company A, against every tool, never sees company B's order", () => {
  it.each(EVERY_TOOL_CALL)("%s %j", async (name, args) => {
    const r = await call(a, name, args);
    expect(r.result?.isError).toBeFalsy();
    const everything = JSON.stringify(r.result);
    // B's order: 7777 cleaners at 2,400 = 18,664,800 PKR. None of it may show.
    expect(everything).not.toContain(String(MARK));
    expect(everything).not.toContain("18664800");
    expect(everything).not.toContain(b.orgId);
  });

  it("still has exactly its own 203 orders, while B has 204", async () => {
    const count = async (who: Connection) =>
      ((await call(who, "list_orders", { limit: 1 })).result?.structuredContent as { matching: { orders: number } }).matching.orders;
    expect(await count(a)).toBe(203);
    expect(await count(b)).toBe(204);
  });

  it("A's new order lands in A only", async () => {
    await call(a, "create_order", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 3 }] });
    const bOrders = (await call(b, "list_orders", { customer: "Quetta" })).result?.structuredContent as { orders: { order_no: string }[]; matching: { orders: number } };
    const aOrders = (await call(a, "list_orders", { customer: "Quetta" })).result?.structuredContent as { matching: { orders: number } };
    expect(aOrders.matching.orders).toBe(bOrders.matching.orders + 1);
  });
});
