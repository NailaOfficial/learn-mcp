# Progress (learner file)

Last updated: 2026-11-27 (step 03 built), by Claude in a cloud session for Naila Ameer.

## Upstream

`panaversity/learn-mcp` @ `b1b506f2f9e641e0e3d534888f760e8f0754e9f5`, reviewed 2026-11-27.

## Git state

- Fork `NailaOfficial/learn-mcp` created by Naila on 2026-11-27 and verified: owner `NailaOfficial` (id 187413879), `fork: true`, parent `panaversity/learn-mcp`, public, default branch `main`.
- `origin` = the fork, `upstream` = `panaversity/learn-mcp`. Step 01 code and these docs are pushed to `main`. No tags yet.

## Done and verified

- Step 01: deployed at https://learn-mcp-step-01.naila-mcp.workers.dev/mcp, works in claude.ai and ChatGPT, screenshots committed. Tagged `step-01-done` (commit c84c929). Evidence: `step-01-hello-world/VERIFICATION.md`.

- Step 02: deployed at https://learn-mcp-step-02.naila-mcp.workers.dev/mcp (KV NOTES), works in claude.ai and ChatGPT, screenshots committed, tagged `step-02-done` (df667fe).

## In progress

- Step 03 (Resources and Prompts): code in `step-03-resources-and-prompts/` pushed to `main`. `note://{id}` resource template, `summarize_notes` prompt (optional `tag`), completions, list-changed notifications. Reuses the step 02 NOTES namespace. Typecheck clean, 27 tests pass (resources/list paginated). Deployed by Naila (version 7a4b675f), live health check ok, live Inspector shows the template and the prompt. Claude and ChatGPT tests pending.

## Pending

| Item | Who | Why |
| --- | --- | --- |
| Step 00 answers in `step-00-readiness-check/NOTES.md`; commit, tag `step-00-done`, push | Naila | It is her self-test |
| Confirm the form's later pages (fork URL, step, live URL fields) | Naila | Only the first page was readable from the cloud session; see docs/submission-prep.md |

## Commands

```bash
cd step-01-hello-world
npm install
npm run typecheck
npm test
npm run dev      # http://localhost:8787/mcp
npm run deploy   # after npx wrangler login
```

## Next exact action

Naila: `cd C:\Users\nc\learn-mcp`, `git pull`, then `cd step-03-resources-and-prompts`, `npm install`, `npm run deploy`. Add https://learn-mcp-step-03.naila-mcp.workers.dev/mcp as a connector in claude.ai and ChatGPT, attach a note as a resource and run "Summarize this week's notes" (or use the MCP Inspector where a client hides them), send screenshots. Claude then records the results, crops and blurs the screenshots, and Naila pushes the tag `step-03-done`.
