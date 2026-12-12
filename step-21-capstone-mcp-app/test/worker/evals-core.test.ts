import { describe, expect, it } from "vitest";
import prompts from "../../evals/prompts.json";
import tools from "../../evals/tools.snapshot.json";
import { checkPrompts, choiceRequest, confusions, firstChoice, score, type EvalPrompt, type ToolDef } from "../../scripts/evals-core.ts";

const P = prompts.prompts as EvalPrompt[];
const T = tools as ToolDef[];

describe("the eval set", () => {
  it("has 26 prompts, and every expected tool and argument exists in the tool snapshot", () => {
    expect(P.length).toBe(26);
    expect(checkPrompts(P, T)).toEqual([]);
  });
  it("covers every kind of tool: reads, writes, widgets, admin and destructive ones", () => {
    const tools = new Set(P.map((p) => p.expect.tool));
    for (const t of ["list_products", "get_product", "record_stock_movement", "suggest_reorder", "create_purchase_order", "submit_purchase_order", "receive_purchase_order", "cancel_purchase_order", "show_inventory_dashboard", "update_company_settings"]) expect(tools.has(t), t).toBe(true);
    expect(new Set(P.map((p) => p.role))).toEqual(new Set(["manager", "staff", "admin"]));
  });
  it("sends the saved tool definitions and nothing is run", () => {
    const r = choiceRequest("m", T, P[0]!);
    expect(r.tools.length).toBe(T.length);
    expect(r.tool_choice).toEqual({ type: "auto" });
    expect(JSON.stringify(r)).not.toContain("authorization");
  });
});

describe("scoring", () => {
  it("passes the right tool with the expected arguments (extra arguments are fine, case is ignored for text)", () => {
    expect(score({ tool: "get_order", args: { order_no: "SO-1204" } }, { tool: "get_order", input: { order_no: "so-1204", x: 1 } }).ok).toBe(true);
  });
  it("fails a wrong tool, no tool, and wrong or missing arguments, and says why", () => {
    expect(score({ tool: "get_order" }, { tool: "list_orders", input: {} })).toMatchObject({ ok: false, toolOk: false });
    expect(score({ tool: "get_order" }, { tool: null, input: {} }).why).toContain("no tool");
    expect(score({ tool: "get_sales_summary", args: { by: "month" } }, { tool: "get_sales_summary", input: { by: "product" } })).toMatchObject({ ok: false, toolOk: true, argsOk: false });
    expect(score({ tool: "get_sales_summary", args: { by: "month" } }, { tool: "get_sales_summary", input: {} }).ok).toBe(false);
  });
  it("reads a tool_use block, or an mcp_tool_use block, or nothing", () => {
    expect(firstChoice([{ type: "text" }, { type: "tool_use", name: "a", input: { x: 1 } }])).toEqual({ tool: "a", input: { x: 1 } });
    expect(firstChoice([{ type: "mcp_tool_use", name: "b", input: {} }]).tool).toBe("b");
    expect(firstChoice([{ type: "text" }]).tool).toBeNull();
  });
  it("lists the pairs of tools the model mixed up", () => {
    const row = (e: string, c: string) => ({ p: { id: "x", role: "staff" as const, prompt: "", expect: { tool: e } }, got: { tool: c, input: {} }, s: score({ tool: e }, { tool: c, input: {} }) });
    expect(confusions([row("a", "b"), row("a", "b"), row("c", "c")])).toEqual([{ expected: "a", chose: "b", n: 2 }]);
  });
  it("catches a prompt that expects a tool that does not exist (a renamed tool)", () => {
    expect(checkPrompts([{ id: "z", role: "staff", prompt: "p", expect: { tool: "gone_tool" } }], T)[0]).toContain("not in the tool list");
  });
});
