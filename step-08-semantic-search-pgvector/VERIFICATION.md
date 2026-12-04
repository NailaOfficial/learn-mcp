# Step 08 verification

Live MCP URL: https://learn-mcp-step-08.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-04)

- `npm run typecheck`: clean.
- `npm test`: 147 passed (9 files). New: `test/tenancy/search.test.ts` (two companies, same question, own rule each; never another company's passage; abstain; empty company; admin add and replace; member refused and nothing written; members can search), `test/db/retrieval.test.ts` (question set against the baseline, 1,024 dimensions, wrong-size vector refused by the column, rule splitting). RLS and migration tests updated for the two new tables (14 tables, all forced).
- `npm run eval:retrieval` (test embedder): found in top three 10/10, abstained 2/2.
- Tests run with `remoteBindings: false` so the Workers AI binding is never called.

## Live

Pending: Neon branch, D1, KV, Hyperdrive, deploy, embed with bge-m3, `eval:retrieval -- --real`, tests in claude.ai and ChatGPT.
