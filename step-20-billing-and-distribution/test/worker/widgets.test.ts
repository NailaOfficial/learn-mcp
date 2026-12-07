import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Widgets (MCP Apps), checked through the real Worker: which tools point at a
 * widget, that the widget files are served with the right type, that they are
 * self-contained, and that the data they get is only the caller's company's.
 */
type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type ToolInfo = { name: string; description?: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } };
type Contents = { uri: string; mimeType: string; text: string; _meta?: { ui?: Record<string, unknown> } };

const MIME = "text/html;profile=mcp-app";
let me: Connection;
let other: Connection;

async function rpc<R>(who: Connection, method: string, params: Record<string, unknown> = {}, name?: string) {
  const res = await mcpRequest(who.token, method, params, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<R>;
}
const call = (who: Connection, name: string, args: Record<string, unknown> = {}) => rpc<ToolResult>(who, "tools/call", { name, arguments: args }, name);

beforeAll(async () => {
  me = await connect(`widgets-${crypto.randomUUID()}@example.com`);
  other = await connect(`widgets-other-${crypto.randomUUID()}@example.com`);
  await seedCompany(me.orgId);
  await seedCompany(other.orgId);
});

describe("tools that show a widget", () => {
  it("list_orders, get_sales_summary, open_order_form and the report tools point at their widget; the others do not", async () => {
    const tools = (await rpc<{ tools: ToolInfo[] }>(me, "tools/list")).result!.tools;
    const uriOf = (name: string) => tools.find((t) => t.name === name)?._meta?.ui?.resourceUri;
    expect(uriOf("list_orders")).toBe("ui://stockroom/orders.html");
    expect(uriOf("get_sales_summary")).toBe("ui://stockroom/sales-chart.html");
    expect(uriOf("open_order_form")).toBe("ui://stockroom/order-form.html");
    // Step 14: the report task widget, shown by the tool that starts a report and by the one that reads it.
    expect(uriOf("generate_sales_report")).toBe("ui://stockroom/task-status.html");
    expect(uriOf("get_report_status")).toBe("ui://stockroom/task-status.html");
    // Step 19: the dashboard, shown by show_dashboard.
    expect(uriOf("show_dashboard")).toBe("ui://stockroom/dashboard.html");
    // Step 20: the plan widget, with no checkout in it.
    expect(uriOf("get_my_plan")).toBe("ui://stockroom/plan.html");
    expect(tools.filter((t) => t._meta?.ui?.resourceUri).map((t) => t.name).sort()).toEqual(["generate_sales_report", "get_my_plan", "get_report_status", "get_sales_summary", "list_orders", "open_order_form", "show_dashboard"]);
  });

  it("the descriptions tell the model there is a widget, so it picks the right tool", async () => {
    const tools = (await rpc<{ tools: ToolInfo[] }>(me, "tools/list")).result!.tools;
    for (const name of ["list_orders", "get_sales_summary", "open_order_form", "generate_sales_report", "get_report_status", "show_dashboard", "get_my_plan"]) {
      expect(tools.find((t) => t.name === name)?.description, name).toMatch(/widget/i);
    }
  });
});

describe("the widget resources", () => {
  it("are listed with the MCP Apps type", async () => {
    const list = (await rpc<{ resources: { uri: string; mimeType: string }[] }>(me, "resources/list")).result!.resources;
    for (const uri of ["ui://stockroom/orders.html", "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html", "ui://stockroom/task-status.html", "ui://stockroom/dashboard.html", "ui://stockroom/plan.html"]) {
      expect(list.find((r) => r.uri === uri)?.mimeType, uri).toBe(MIME);
    }
  });

  it("are served as one self-contained HTML page each: no outside scripts, styles or connections", async () => {
    for (const uri of ["ui://stockroom/orders.html", "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html", "ui://stockroom/task-status.html"]) {
      const read = await rpc<{ contents: Contents[] }>(me, "resources/read", { uri }, uri);
      const content = read.result!.contents[0]!;
      expect(content.mimeType).toBe(MIME);
      expect(content.text.toLowerCase()).toContain("<!doctype html>");
      // A src or href pointing at another site would be blocked by the host's sandbox.
      expect(content.text).not.toMatch(/<(script|link)[^>]+(src|href)=["']https?:/i);
      expect(content.text).not.toMatch(/<script[^>]+src=/i);
      // Nobody's company data is baked into the file: it is the same for every company.
      expect(content.text).not.toMatch(/SO-1\d{3}/);
    }
  });

  it("are the same files for every company", async () => {
    const mine = (await rpc<{ contents: Contents[] }>(me, "resources/read", { uri: "ui://stockroom/orders.html" }, "ui://stockroom/orders.html")).result!.contents[0]!.text;
    const theirs = (await rpc<{ contents: Contents[] }>(other, "resources/read", { uri: "ui://stockroom/orders.html" }, "ui://stockroom/orders.html")).result!.contents[0]!.text;
    expect(mine).toBe(theirs);
  });
});

describe("open_order_form", () => {
  it("returns this company's customers and products, the pre-filled values, and a text fallback", async () => {
    const res = await call(me, "open_order_form", { customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 5 }] });
    const sc = res.result!.structuredContent as {
      customers: { name: string; city: string }[];
      products: { name: string; list_price: number }[];
      prefill: { customer: string | null; items: { product: string; quantity: number }[] };
    };
    expect(sc.customers).toHaveLength(12);
    expect(sc.customers.map((c) => c.name)).toContain("Mehran Stationers");
    expect(sc.products.map((p) => p.name)).toContain("USB-C cable 1m");
    expect(sc.prefill).toEqual({ customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 5 }] });
    // Hosts without widgets only read this: it must say how to carry on.
    expect(res.result!.content![0]!.text).toMatch(/create_order/);
  });

  it("without arguments the form starts empty", async () => {
    const res = await call(me, "open_order_form");
    expect((res.result!.structuredContent as { prefill: unknown }).prefill).toEqual({ customer: null, items: [] });
  });

  it("rejects an unreasonable pre-fill (more than 20 lines, zero quantity)", async () => {
    const tooMany = await call(me, "open_order_form", { items: Array.from({ length: 21 }, () => ({ product: "x", quantity: 1 })) });
    expect(tooMany.error ?? tooMany.result?.isError).toBeTruthy();
    const zero = await call(me, "open_order_form", { items: [{ product: "x", quantity: 0 }] });
    expect(zero.error ?? zero.result?.isError).toBeTruthy();
  });

  it("opening the form writes nothing, but the create_order call it makes records the order for this company only", async () => {
    const before = (await call(me, "list_orders", { limit: 1 })).result!.structuredContent as { matching: { orders: number } };
    await call(me, "open_order_form");
    const same = (await call(me, "list_orders", { limit: 1 })).result!.structuredContent as { matching: { orders: number } };
    expect(same.matching.orders).toBe(before.matching.orders);

    // What the widget does when the user presses Create order (callServerTool through the host):
    const made = await call(me, "create_order", { customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 3 }] });
    expect(made.result!.isError).not.toBe(true);
    const after = (await call(me, "list_orders", { limit: 1 })).result!.structuredContent as { matching: { orders: number } };
    expect(after.matching.orders).toBe(before.matching.orders + 1);
    const theirs = (await call(other, "list_orders", { limit: 1 })).result!.structuredContent as { matching: { orders: number } };
    expect(theirs.matching.orders).toBe(before.matching.orders);
  });

  it("the widget's pagination works: list_orders with the cursor returns the next page of this company's orders", async () => {
    const first = (await call(me, "list_orders", { limit: 5 })).result!.structuredContent as { orders: { order_no: string }[]; nextCursor: string };
    const next = (await call(me, "list_orders", { limit: 5, cursor: first.nextCursor })).result!.structuredContent as { orders: { order_no: string }[] };
    expect(next.orders).toHaveLength(5);
    expect(next.orders.map((o) => o.order_no).filter((n) => first.orders.some((f) => f.order_no === n))).toEqual([]);
  });
});

describe("tools still answer in plain text for hosts without widgets", () => {
  it("list_orders and get_sales_summary keep their text summary next to the structured result", async () => {
    const orders = await call(me, "list_orders", { limit: 3 });
    expect(orders.result!.content![0]!.text).toMatch(/matching orders/);
    const sales = await call(me, "get_sales_summary", { by: "month" });
    expect(sales.result!.content![0]!.text).toMatch(/PKR/);
  });
});
