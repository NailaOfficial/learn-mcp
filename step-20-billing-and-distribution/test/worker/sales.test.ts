import { beforeAll, describe, expect, it } from "vitest";
import { QUESTIONS, QUESTION_NAMES, TOPIC_NAMES } from "../../src/sales";
import { seedCompany } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

type ToolResult = {
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

let me: Connection;

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(me.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}
const rowsOf = (r: JsonRpcResponse<ToolResult>) => r.result?.structuredContent?.rows as Record<string, unknown>[];
const textOf = (r: JsonRpcResponse<ToolResult>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";

beforeAll(async () => {
  me = await connect(`sales-${crypto.randomUUID()}@example.com`);
  await seedCompany(me.orgId);
});

describe("the tool list", () => {
  it("lists every tool; only the order, draft and admin company tools write, and only remove_member, add_policy_document and clear_draft destroy", async () => {
    const res = (await (await mcpRequest(me.token, "tools/list")).json()) as JsonRpcResponse<{
      tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[];
    }>;
    const tools = res.result!.tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_playbook",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_order",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "open_order_form",
      "read_audit_log",
      "remove_member",
      "search_sales_policy",
      "show_dashboard",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    const writes = new Set(["create_order", "add_to_draft", "clear_draft", "submit_draft", "update_company_settings", "invite_member", "remove_member", "add_policy_document", "update_company_playbook", "bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report", "upgrade_plan"]);
    for (const t of tools) {
      expect(t.annotations, t.name).toMatchObject({ readOnlyHint: !writes.has(t.name), destructiveHint: ["remove_member", "add_policy_document", "clear_draft"].includes(t.name) });
    }
  });

  it("no tool takes a company or user ID as input", async () => {
    const res = (await (await mcpRequest(me.token, "tools/list")).json()) as JsonRpcResponse<{
      tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
    }>;
    for (const t of res.result!.tools) {
      for (const field of Object.keys(t.inputSchema.properties ?? {})) {
        expect(field, `${t.name}.${field}`).not.toMatch(/org|company|tenant|user_?id/i);
      }
    }
  });
});

describe("describe_schema", () => {
  it("returns the five tables, their keys, and the caller's row counts", async () => {
    const res = await call("describe_schema");
    const tables = res.result?.structuredContent?.tables as {
      name: string;
      rowsInYourCompany: number;
      primaryKey: string;
      foreignKeys: string[];
      columns: { name: string }[];
    }[];
    expect(tables.map((t) => [t.name, t.rowsInYourCompany])).toEqual([
      ["customers", 12],
      ["categories", 4],
      ["products", 14],
      ["orders", 203],
      ["order_items", 479],
    ]);
    // The company is in every key.
    for (const t of tables) expect(t.primaryKey).toMatch(/^PRIMARY KEY \(org_id, /);
    const items = tables.find((t) => t.name === "order_items")!;
    expect(items.foreignKeys).toEqual([
      "FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id)",
      "FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, product_id)",
    ]);
    expect(textOf(res)).toContain("order_items (479 rows)");
  });
});

describe("answer_business_question", () => {
  it.each(QUESTION_NAMES)("answers %s with its fixed columns", async (question) => {
    const res = await call("answer_business_question", { question });
    expect(res.result?.isError).toBeFalsy();
    const rows = rowsOf(res);
    expect(rows.length).toBeGreaterThan(0);
    expect(Object.keys(rows[0]!)).toEqual(QUESTIONS[question].columns);
    expect(res.result?.structuredContent).toMatchObject({ question, currency: "PKR" });
  });

  it("gives twelve months that add up to the total", async () => {
    const months = rowsOf(await call("answer_business_question", { question: "monthly_revenue" }));
    expect(months.map((m) => m.month)).toEqual([
      "2025-12",
      ...Array.from({ length: 11 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
    ]);
    const sum = months.reduce((s, m) => s + Number(m.revenue), 0);
    expect(Math.round(sum * 100) / 100).toBe(4869800);
  });

  it("filters by dates (November 2026 only)", async () => {
    const res = await call("answer_business_question", { question: "monthly_revenue", from: "2026-11-01", to: "2026-11-30" });
    expect(rowsOf(res).map((m) => m.month)).toEqual(["2026-11"]);
    expect(res.result?.structuredContent?.period).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("respects the limit on ranked questions", async () => {
    const rows = rowsOf(await call("answer_business_question", { question: "top_products", limit: 3 }));
    expect(rows).toHaveLength(3);
    expect(Number(rows[0]!.revenue)).toBeGreaterThanOrEqual(Number(rows[1]!.revenue));
  });

  it("finds the product nobody bought", async () => {
    const rows = rowsOf(await call("answer_business_question", { question: "products_never_sold" }));
    expect(rows).toEqual([{ product: "Bubble wrap roll 50m", category: "Packaging", list_price: 2600 }]);
  });

  it.each<[Record<string, unknown>, string]>([
    [{ question: "DROP TABLE orders" }, "an unknown question"],
    [{ question: "top_products", limit: 51 }, "a limit over 50"],
    [{ question: "monthly_revenue", from: "2026-13-01" }, "a month that doesn't exist"],
    [{ question: "monthly_revenue", to: "2026-02-30" }, "a day that doesn't exist"],
    [{ question: "monthly_revenue", from: "last month" }, "a date in words"],
    [{ question: "monthly_revenue", from: "2026-11-30", to: "2026-11-01" }, "from after to"],
  ])("refuses %j (%s)", async (args, _why) => {
    const res = await call("answer_business_question", args);
    // Invalid input comes back as a tool error, never as a database query.
    expect(res.result?.isError ?? Boolean(res.error)).toBe(true);
  });
});

describe("compare_designs", () => {
  const findings = async (topic: string) =>
    ((await call("compare_designs", { topic })).result?.structuredContent?.findings as string[]).join("\n");

  it("runs every topic", async () => {
    for (const topic of TOPIC_NAMES) expect((await call("compare_designs", { topic })).result?.isError).toBeFalsy();
  });

  it("explains why the spreadsheet gave Mehran Stationers two cities", async () => {
    const text = await findings("customer_cities");
    expect(text).toMatch(/Mehran Stationers has 2 cities in the spreadsheet: Hyderabad .*; Karachi/);
    expect(text).toContain("The customers table stores the city once: Karachi.");
  });

  it("finds the mistyped tax rate", async () => {
    expect(await findings("category_tax_rates")).toMatch(/Packaging has 2 different tax rates.*17% on 1 rows.*stores it once: 15%/);
  });

  it("shows the naive spreadsheet total misses the crowded rows", async () => {
    expect(await findings("total_revenue")).toMatch(/6 rows hold several products in one cell.*normalized tables give 4869800 PKR/);
  });

  it("explains the price change as a copy kept on purpose", async () => {
    expect(await findings("product_prices")).toMatch(/A4 copy paper \(ream\) was sold at 1450 and 1600 PKR.*on purpose/);
  });

  it("shows the delete anomaly", async () => {
    expect(await findings("one_order_customers")).toMatch(/Saddar Wholesale appears only on order SO-\d+.*delete anomaly/);
  });
});
