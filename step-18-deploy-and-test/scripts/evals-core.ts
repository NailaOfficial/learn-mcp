/**
 * Step 17: the pure parts of the eval set (no network), so they are unit-tested (test/worker/evals-core.test.ts).
 * The runner (scripts/evals.ts) sends the prompts to the Claude API; this file builds the requests and scores the answers.
 */
export type Expect = { tool: string; args?: Record<string, unknown>; widget?: string };
export type EvalPrompt = { id: string; role: "manager" | "staff" | "admin"; prompt: string; expect: Expect; note?: string };
export type ToolDef = { name: string; description: string; input_schema: unknown; widget: string | null };

export const SYSTEM =
  "You are the assistant inside a company's sales workspace, helping a {role} of a small distributor. " +
  "Use the tools when they fit. If the request is clear, call the tool. Don't ask questions you can answer with a tool.";

/** The Messages API request for the choice-only eval: the tool definitions, one prompt, nothing is run. */
export function choiceRequest(model: string, tools: ToolDef[], p: EvalPrompt) {
  return {
    model,
    max_tokens: 400,
    system: SYSTEM.replace("{role}", p.role),
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: p.prompt }],
  };
}

export type Choice = { tool: string | null; input: Record<string, unknown> };

/** The first tool_use block of a Messages API answer (or null when the model answered in words). */
export function firstChoice(content: { type: string; name?: string; input?: Record<string, unknown> }[]): Choice {
  const use = content.find((b) => b.type === "tool_use" || b.type === "mcp_tool_use");
  return use ? { tool: use.name ?? null, input: use.input ?? {} } : { tool: null, input: {} };
}

export type Score = { ok: boolean; toolOk: boolean; argsOk: boolean; why: string };

/** The expected arguments must all be present in what the model sent; extra arguments are fine. Strings compare ignoring case. */
export function score(expect: Expect, got: Choice): Score {
  const toolOk = got.tool === expect.tool;
  const wanted = Object.entries(expect.args ?? {});
  const missing = wanted.filter(([k, v]) => {
    const g = got.input[k];
    return typeof v === "string" && typeof g === "string" ? g.toLowerCase() !== v.toLowerCase() : JSON.stringify(g) !== JSON.stringify(v);
  });
  const argsOk = toolOk && missing.length === 0;
  const why = !toolOk ? `chose ${got.tool ?? "no tool"}, expected ${expect.tool}` : missing.length ? `arguments differ: ${missing.map(([k]) => k).join(", ")}` : "";
  return { ok: toolOk && argsOk, toolOk, argsOk, why };
}

/** Prompts that may run for real against the server: only tools that don't write. */
export const READ_ONLY_TOOLS = new Set([
  "answer_business_question", "get_sales_summary", "list_orders", "get_order", "view_draft", "find_products", "search_sales_policy",
  "describe_schema", "get_report_status", "list_company_members", "list_recent_events", "read_audit_log", "get_company_settings", "get_company_playbook",
]);

/** Structural checks on the prompt file itself: unique ids, every expected tool exists in the snapshot. */
export function checkPrompts(prompts: EvalPrompt[], tools: ToolDef[]): string[] {
  const problems: string[] = [];
  const names = new Set(tools.map((t) => t.name));
  const seen = new Set<string>();
  for (const p of prompts) {
    if (seen.has(p.id)) problems.push(`${p.id}: duplicate id`);
    seen.add(p.id);
    if (!names.has(p.expect.tool)) problems.push(`${p.id}: expected tool ${p.expect.tool} is not in the tool list`);
    const def = tools.find((t) => t.name === p.expect.tool);
    for (const k of Object.keys(p.expect.args ?? {})) {
      const props = (def?.input_schema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
      if (def && !(k in props)) problems.push(`${p.id}: ${p.expect.tool} has no argument ${k}`);
    }
    if (p.expect.widget && def && !def.widget) problems.push(`${p.id}: expects a widget but ${p.expect.tool} has none`);
  }
  return problems;
}

/** A Markdown results table. */
export function resultsTable(rows: { p: EvalPrompt; got: Choice; s: Score }[]): string {
  const lines = ["| id | role | prompt | expected | chose | result |", "| --- | --- | --- | --- | --- | --- |"];
  for (const { p, got, s } of rows) lines.push(`| ${p.id} | ${p.role} | ${p.prompt.replace(/\|/g, "/")} | ${p.expect.tool} | ${got.tool ?? "none"} | ${s.ok ? "ok" : "FAIL: " + s.why} |`);
  return lines.join("\n");
}

/** Tools the model confused: for each wrong choice, the pair (expected, chosen) and how often. */
export function confusions(rows: { p: EvalPrompt; got: Choice; s: Score }[]): { expected: string; chose: string; n: number }[] {
  const map = new Map<string, number>();
  for (const { p, got, s } of rows) if (!s.toolOk) map.set(`${p.expect.tool}\u0000${got.tool ?? "none"}`, (map.get(`${p.expect.tool}\u0000${got.tool ?? "none"}`) ?? 0) + 1);
  return [...map].map(([k, n]) => ({ expected: k.split("\u0000")[0]!, chose: k.split("\u0000")[1]!, n })).sort((a, b) => b.n - a.n);
}
