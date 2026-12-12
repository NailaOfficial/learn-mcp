# Progress (learner file)

See also `docs/board-feedback-checklist.md` (marks other candidates lost, and the 5 Dec bootcamp update merged into this repo).

Last updated: 2026-12-06 (step 12 tagged `step-12-done-v2`; step 13 code written, tests pass, not deployed), by Claude in a cloud session for Naila Ameer.

## Upstream

`panaversity/learn-mcp` @ `b1b506f2f9e641e0e3d534888f760e8f0754e9f5`, reviewed 2026-11-27.

## Git state

- Fork `NailaOfficial/learn-mcp` created by Naila on 2026-11-27 and verified: owner `NailaOfficial` (id 187413879), `fork: true`, parent `panaversity/learn-mcp`, public, default branch `main`.
- `origin` = the fork, `upstream` = `panaversity/learn-mcp`. Step 01 code and these docs are pushed to `main`. No tags yet.

## Done and verified

- Step 01: deployed at https://learn-mcp-step-01.naila-mcp.workers.dev/mcp, works in claude.ai and ChatGPT, screenshots committed. Tagged `step-01-done` (commit c84c929). Evidence: `step-01-hello-world/VERIFICATION.md`.

- Step 02: deployed at https://learn-mcp-step-02.naila-mcp.workers.dev/mcp (KV NOTES), works in claude.ai and ChatGPT, screenshots committed, tagged `step-02-done` (df667fe).

- Step 03: deployed at https://learn-mcp-step-03.naila-mcp.workers.dev/mcp (same NOTES namespace, version 7a4b675f). `note://{id}` resources (paginated `resources/list`) and the `summarize_notes` prompt. claude.ai runs the prompt and the tools but does not show template resources; ChatGPT runs the tools but shows neither prompts nor resources; resources proven live with the MCP Inspector. Tagged `step-03-done` (028fc56, confirmed with git ls-remote).

## In progress

- Step 04 is verified (deployed version 085fd5cc, tested in claude.ai and ChatGPT, both used CIMD). Tagged `step-04-done` (4f5b472, confirmed with git ls-remote on the private repo). Silent walkthrough video and dubbing guide PDF made (kept outside the repo). Defence video postponed to about 10 to 12 Dec (link to be added to step-04-auth/NOTES.md).

- Step 05 verified: deployed (5f928a08), Neon branch `step-05` migrated and seeded, tested in claude.ai and ChatGPT. Own auth D1 `learn-mcp-auth-05`, account naila-step05@example.com. Tagged `step-05-done` (ba83f46, confirmed with git ls-remote). Evidence: step-05-relational-databases/VERIFICATION.md.

- Step 06 verified: Hyperdrive dfa9abcc (caching off), connector role, RLS forced, deployed 5b2f4159, tested in claude.ai and ChatGPT. Account naila-step06@example.com. Tagged `step-06-done` (f02286d, confirmed with git ls-remote).

- Step 07 verified: D1 learn-mcp-auth-07, KV CACHE, Neon branch step-07 with two databases (neondb and stockroom_enterprise), two Hyperdrive configs (caching off), deployed ee60d4ec then 643628b4 (health-name fix), tested in claude.ai and ChatGPT with two companies (shared and enterprise) and a refused cross-company request. Accounts naila-step07 and naila-ent07. Evidence: step-07-multi-tenancy/VERIFICATION.md. Tag `step-07-done` pending.

- Step 10 (Skills over MCP): deployed (version 59158f0f) and verified live on 5 Dec. Claude loads the shared skill, follows the company playbook and reloads when the playbook changes; ChatGPT has partial skill support and used `get_company_playbook`; the Enterprise company saw no playbook (isolation). Blurred screenshots `claude.png`..`claude-5.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-enterprise-1..3.png` are in the step folder. Next: Naila tags `step-10-done`. Milestone: defence video pending (about 10 to 12 Dec).

- Step 14 (Tasks): started 6 Dec. `step-14-tasks/` copied from step 13 and renamed (commit 2941892), typecheck and 238 tests pass. Resource IDs are placeholders; no Cloudflare or Neon resource created yet. Tasks code not written yet.

## Where the work lives (from 28 Nov 2026)

Work from step 04 on is pushed to the private repo `NailaOfficial/learn-mcp-private` (remote `origin` on Naila's PC; the public fork is remote `fork`). Around 12 to 13 Dec everything (commits and tags) is pushed to the fork, the fork is the one submitted.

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

Step 13 (Cloudflare Workflows) is DONE: deployed (version 5e0b6f7a), verified live in Claude, ChatGPT and ChatGPT Enterprise, reflection written by Naila, tagged `step-13-done` on 4edc19c (confirmed with git ls-remote, 6 Dec 23:14). Video and points PDF made. Next: Step 14 (Tasks, backed by the step 13 Workflow): read its README in full, then copy step 13 per AGENTS.md; a SECOND Neon project is needed (step 13 was the 10th branch of the first).

Previous: Step 11 (Durable Objects) is verified live and tagged `step-11-done` (8ed4611, confirmed with git ls-remote, 6 Dec). Worker version f2567b32, D1 learn-mcp-auth-11, KV CACHE, Neon branch step-11, Hyperdrive a8747e7e and 65a29930 (caching off), Workers Paid plan active. Tested in claude.ai and ChatGPT: draft across messages and submit (SO-1204), exact limit of 20 write calls per minute, same draft in both apps, a second user on an enterprise company with its own draft and no leak. Evidence: step-11-durable-objects/VERIFICATION.md. The step 11 video and PDF are made (kept out of the repo). Next: defence videos for steps 4, 8 and 10 (Naila records with her own voice, Claude gives points and questions only, never a script), then step 12 (Queues). Still open: compat dates of steps 7 to 10 (cleanup with -v2 tags), the 25 dollar spending limit (do not set before discussing), budget alerts 7 and 10 dollars, Neon second project after step 13, Naila's reflection lines for steps 1 to 9.

- Step 08 verified: D1 learn-mcp-auth-08, KV CACHE, Neon branch step-08, Hyperdrive 2ed81601 and ab706e53 (caching off), deployed 1bca527b. pgvector search with real bge-m3 (eval 10/10 found, 2/2 abstained at threshold 0.55). Tested in claude.ai and ChatGPT with two companies (same 7% discount question: company A line 1, company B line 2). Tagged `step-08-done` (e8c3697, confirmed with git ls-remote). Evidence: step-08-semantic-search-pgvector/VERIFICATION.md. Milestone: defence video pending (about 10 to 12 Dec).

- Step 11 verified and tagged `step-11-done` (8ed4611). Durable Object UserState per user (org:<orgId>:user:<userId>), 20 write calls per minute exactly, two-phase safe submit with orders.request_ref (migration 0010).

- Step 14: Tasks code and 284 local tests done (uncommitted resources: none created). Waiting for Naila's 'Neon ho gaya' before any resource commands.

- Step 17 (Testing, evals, observability): code and 390 local tests done (8 Dec), resources not created; checklist docs/step-17-resources.md. 30 eval prompts + tool snapshot, traces and spans, ARCHITECTURE.md with check and self-test, CI workflow (.github/workflows/step-17-ci.yml). Evals not run (need her API key and yes).
- Step 16 (Security hardening): code and 381 local tests done (8 Dec), resources not created yet; checklist in docs/step-16-resources.md. Six irreversible tools confirm through elicitation (two-call fallback), audit_log (migration 0016), read limit, SECURITY.md.
- Step 15 (Events): code and 357 local tests done (7 Dec night), resources not created yet; checklist in docs/step-15-resources.md. Steps 16 and later: code prepared in advance, deployed only after her resources.

- Step 21 (Capstone, Stockroom Inventory): code and 106 local tests done (8 Dec), resources not created; checklist docs/step-21-resources.md. Her items: resources, deploy, client tests, CLIENT.md with a real client, videos, Reflection, required-reading paragraph, tag.

## Step 15 (8 Dec 2026, night)
Deployed and live-tested in claude.ai and ChatGPT (admin, member, other company). Reflection written by Naila. Tag `step-15-done` moved once to the finishing commit 614436c (branch step-15-finish, 614436c) because the first tag sat on 81d1b94, before the evidence and Reflection. Defence video (milestone) still to be recorded by Naila at the end. Helper video and points PDF made (out/Step-15-*).
