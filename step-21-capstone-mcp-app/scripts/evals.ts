/**
 * npm run evals
 *
 * Part 1, choice-only: sends every prompt in evals/prompts.json to the Claude API together with the tool
 * definitions saved in evals/tools.snapshot.json (the same ones tools/list returns; a test keeps the file honest),
 * and checks which tool and arguments the model CHOOSES. Nothing is run. Needs ANTHROPIC_API_KEY in .dev.vars.
 *
 * Part 2, a short run with the staging server attached through the MCP connector (read-only prompts only; the
 * connector runs the tools it calls). Needs EVAL_MCP_URL (https://.../mcp) and EVAL_MCP_TOKEN (an OAuth access
 * token for a test user) in .dev.vars; skipped when they are missing. Widgets are NOT checked here (the
 * connector returns none): check them in the manual pass in Claude and ChatGPT.
 *
 * Costs a little per run (about 30 short requests for part 1). Writes evals/results.md. Exit code 1 if the
 * score drops below evals/eval-baseline.json's "minimumChoiceScore".
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { READ_ONLY_TOOLS, checkPrompts, choiceRequest, confusions, firstChoice, resultsTable, score, type EvalPrompt, type ToolDef } from "./evals-core.ts";

function devVars(): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(".dev.vars")) return out;
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!.replace(/^"|"$/g, "");
  }
  return out;
}
const vars = { ...devVars(), ...process.env } as Record<string, string | undefined>;
const key = vars.ANTHROPIC_API_KEY;
if (!key) {
  console.error("ANTHROPIC_API_KEY is missing. Put it in .dev.vars (never commit it).");
  process.exit(2);
}
const model = vars.EVAL_MODEL ?? "claude-sonnet-5-5";

const prompts = (JSON.parse(readFileSync("evals/prompts.json", "utf8")) as { prompts: EvalPrompt[] }).prompts;
const tools = JSON.parse(readFileSync("evals/tools.snapshot.json", "utf8")) as ToolDef[];
const problems = checkPrompts(prompts, tools);
if (problems.length) {
  console.error("The prompt file does not match the tools:\n" + problems.join("\n"));
  process.exit(2);
}

async function messages(body: unknown, beta?: string) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key!, "anthropic-version": "2023-06-01", ...(beta ? { "anthropic-beta": beta } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { content: { type: string; name?: string; input?: Record<string, unknown> }[] };
}

console.log(`Part 1: choice-only, ${prompts.length} prompts, model ${model}\n`);
const rows: { p: EvalPrompt; got: ReturnType<typeof firstChoice>; s: ReturnType<typeof score> }[] = [];
for (const p of prompts) {
  const got = firstChoice((await messages(choiceRequest(model, tools, p))).content);
  const s = score(p.expect, got);
  rows.push({ p, got, s });
  console.log(`${s.ok ? "ok  " : "FAIL"} ${p.id} ${p.prompt}${s.ok ? "" : "\n       " + s.why}`);
}
const passed = rows.filter((r) => r.s.ok).length;
const toolPassed = rows.filter((r) => r.s.toolOk).length;
console.log(`\nTool chosen correctly: ${toolPassed}/${rows.length}. Tool and arguments correct: ${passed}/${rows.length}`);

let out = `# Eval results\n\nModel: ${model}\n\n## Part 1: choice-only\n\nTool chosen correctly: ${toolPassed}/${rows.length}. Tool and arguments correct: ${passed}/${rows.length}.\n\n${resultsTable(rows)}\n`;
const conf = confusions(rows);
out += `\n### Confusions (expected, chosen, count)\n\n${conf.length ? conf.map((c) => `- ${c.expected} -> ${c.chose}: ${c.n}`).join("\n") : "None."}\n`;

if (vars.EVAL_MCP_URL && vars.EVAL_MCP_TOKEN) {
  const readOnly = prompts.filter((p) => READ_ONLY_TOOLS.has(p.expect.tool)).slice(0, 8);
  console.log(`\nPart 2: ${readOnly.length} read-only prompts against ${vars.EVAL_MCP_URL}\n`);
  const live: typeof rows = [];
  for (const p of readOnly) {
    const body = {
      model,
      max_tokens: 800,
      system: choiceRequest(model, tools, p).system,
      messages: [{ role: "user", content: p.prompt }],
      mcp_servers: [{ type: "url", url: vars.EVAL_MCP_URL, name: "stockroom", authorization_token: vars.EVAL_MCP_TOKEN }],
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: Object.fromEntries([...READ_ONLY_TOOLS].map((t) => [t, { enabled: true }])) }],
    };
    const got = firstChoice((await messages(body, "mcp-client-2025-11-20")).content);
    const s = score({ tool: p.expect.tool }, got);
    live.push({ p, got, s });
    console.log(`${s.ok ? "ok  " : "FAIL"} ${p.id} ${p.prompt}`);
  }
  out += `\n## Part 2: through the MCP connector (read-only, tools really ran)\n\n${resultsTable(live)}\n`;
} else {
  out += "\n## Part 2\n\nSkipped: EVAL_MCP_URL and EVAL_MCP_TOKEN are not set.\n";
  console.log("\nPart 2 skipped (EVAL_MCP_URL and EVAL_MCP_TOKEN not set).");
}
writeFileSync("evals/results.md", out);
console.log("\nWrote evals/results.md");

const min = existsSync("evals/eval-baseline.json") ? (JSON.parse(readFileSync("evals/eval-baseline.json", "utf8")) as { minimumChoiceScore: number }).minimumChoiceScore : 0;
if (toolPassed < min) {
  console.error(`Score ${toolPassed} is below the minimum ${min} in evals/eval-baseline.json.`);
  process.exit(1);
}
