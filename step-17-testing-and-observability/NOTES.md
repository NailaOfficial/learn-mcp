# Step 17 notes: Testing, evals and observability

**Live MCP URL:** https://learn-mcp-step-17.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md); this URL works once the step is deployed)

The step 16 server plus:

- **Tests** (`npm test`, Workers runtime): everything from earlier steps, plus `tool-snapshot.test.ts` (the exact tool definitions are saved in `evals/tools.snapshot.json`; a reworded description fails the test until you update the snapshot on purpose) and `evals-core.test.ts` (the eval set and its scoring).
- **Evals** (`npm run evals`): 30 prompts in `evals/prompts.json`. Part 1 sends them to the Claude API with the saved tool definitions and checks which tool and arguments the model chooses (nothing runs). Part 2 attaches the staging server through the MCP connector for read-only prompts (needs `EVAL_MCP_URL` and `EVAL_MCP_TOKEN`; skipped otherwise). Results go to `evals/results.md`. Needs `ANTHROPIC_API_KEY` in `.dev.vars` and costs a little per run: run it only when you decide to.
- **Observability** (see [OBSERVABILITY.md](OBSERVABILITY.md)): a log line per tool call, traces with custom spans.
- **Architecture** (see [ARCHITECTURE.md](ARCHITECTURE.md)): eight rules, `npm run check:architecture`, proof that it fails (`npm run check:architecture:selftest`), and a CI workflow.

## What to do by hand

1. Read ARCHITECTURE.md rule by rule. The rules are my proposal from what the code does; you decide. Write here which ones you kept, changed or removed.
2. Run `npm run check:architecture:selftest` and paste here one failure it printed (the check must fail when a rule is broken). Or plant a violation yourself (for example `import { Client } from "pg";` in `src/server.ts`), run `npm run check:architecture`, paste what it printed, then remove it.
3. Run `npm run evals` once (after you say yes to the cost), read `evals/results.md`, and write which tools the model confused and what you would change in their descriptions. Then set `minimumChoiceScore` in `evals/eval-baseline.json` to the score you measured.
4. After the deploy, find your tool calls in Logs and one trace in the dashboard and screenshot them.

## Known limits

- The model-in-the-loop eval has not been run (it needs your API key and your yes).
- The custom spans could not be seen from here.
- Part 2 of the evals needs an OAuth access token for a test user; there is no easy way to mint one, so it may stay skipped.

## Reflection

(To be written by Naila in her own words: what she learned, what was hard and how she got past it, what she will learn next on her own.)
