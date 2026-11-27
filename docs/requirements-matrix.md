# Requirements matrix (learner file)

Owner: Naila Ameer (`NailaOfficial`). This file is mine, not the bootcamp's. It tracks every step of the bootcamp against its official instructions.

- **Upstream reviewed:** `panaversity/learn-mcp` at commit `b1b506f2f9e641e0e3d534888f760e8f0754e9f5` (2026-11-27 14:48 +05:00, "discussing alternatives to typescript and cloudflare workers")
- **Review date:** 2026-11-27
- **Read in full so far:** root `README.md`, `AGENTS.md` (via `CLAUDE.md`), `SUBMITTING.md`, `step-00-readiness-check/README.md`, `step-01-hello-world/README.md`, `.claude/skills/build-mcp-server/SKILL.md`. Steps 02 and 03 read in full; steps 04 to 21: only their title and **What you will build** have been read so far; each is read in full before it is built.
- **Statuses:** not started / in progress / blocked / verified. "Verified" needs real evidence (deployed URL, screenshots, tag), not just local tests.

## Course-wide rules (source: README.md, SUBMITTING.md, AGENTS.md)

| Rule | Source | Status | Notes |
| --- | --- | --- | --- |
| Work in my own fork `NailaOfficial/learn-mcp`, never a PR to panaversity | README "Set up", SUBMITTING §1 | verified | Fork created 2026-11-27; API shows `fork: true`, parent `panaversity/learn-mcp`, owner `NailaOfficial` |
| Code for each step in its own folder, starting from a copy of the previous step | AGENTS "Step folders" | in progress | Step 01 written |
| Don't edit bootcamp files (README.md, AGENTS.md, SUBMITTING.md, `.claude/skills/`, step READMEs); notes go in each step's `NOTES.md` | README, SUBMITTING §3 | in progress | Followed so far |
| Each step deployed as its own Worker `learn-mcp-step-NN` to my own Cloudflare account | SUBMITTING §5 | verified for step 01 | Naila deploys from her computer (`npm run deploy`); subdomain `naila-mcp.workers.dev` |
| Live `/mcp` URL at the top of each step's `NOTES.md` | SUBMITTING §5 | verified for step 01 | https://learn-mcp-step-01.naila-mcp.workers.dev/mcp |
| Screenshots `claude.png` and `chatgpt.png` in each step folder | SUBMITTING §8 | verified for step 01 | Naila takes them; Claude crops and blurs private chat names |
| Tag `step-NN-done` after deploy, test and screenshots; tags never moved; fixes get `-v2` | SUBMITTING §6 | verified for step 01 | Tag pushes fail from the cloud session, so Naila pushes tags from her computer |
| No secrets in git; `.dev.vars.example` only | SUBMITTING §7 | verified for step 01 | Step 01 has no secrets |
| Project defence video at steps 4, 8, 10, 15, 18, 21, in my own words (not read from an AI script) | SUBMITTING §10 | not started | Pass-or-fail gate |
| Submit once through the form; editable until the deadline | SUBMITTING §8 | not started | Form not inspected yet (see below) |

### Conflict to note

The bootcamp's workflow says **Claude never commits or pushes**: the learner reviews, commits, tags and pushes in GitHub Desktop (README "How we work", AGENTS "Students and submissions"). AGENTS allows pushing to the learner's own fork only when the learner explicitly asks. Naila's master prompt explicitly authorizes commits, pushes and tags to her fork. Step 00's check 1 is a test of Naila doing the commit, tag and push herself, so that one is left to her.

## Steps

| Step | Title (exact) | Source | Required deliverable | Acceptance criteria | Implementation files | Verification | Evidence | Status | Gaps / blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 00 | Step 00: Are You Ready? Readiness Check | `step-00-readiness-check/README.md` | Fork cloned, Claude project set up, `NOTES.md` with tool versions and a row per check; commit, tag `step-00-done`, push (by Naila) | Checklist in README: fork exists; node ≥24, npm, git, `npx wrangler` print versions; seven checks passed or studied; NOTES committed and tagged | `step-00-readiness-check/NOTES.md` | Naila runs the version commands and answers the seven tests on her own computer | NOTES.md (her answers) | in progress | Not graded. The checks are Naila's self-test, so Claude cannot pass them for her; NOTES has a table waiting for her answers |
| 01 | Step 01: Hello World: A Minimal Remote MCP Server on Cloudflare | `step-01-hello-world/README.md` | Worker `learn-mcp-step-01` with `greet` and `get_time` at `/mcp`, deployed to `*.workers.dev`, connected to Claude and ChatGPT | Submission checklist: code in folder and pushed; no secrets; deployed and `/mcp` works; works in Claude; works in ChatGPT; `claude.png`, `chatgpt.png` showing `greet`; NOTES starts with live URL; tag `step-01-done` | `src/index.ts`, `src/server.ts`, `wrangler.jsonc`, `tsconfig.json`, `package.json`, `vitest.config.ts`, `test/mcp.test.ts` | `npm run typecheck`; `npm test` (8 tests incl. 20 concurrent greets); MCP Inspector CLI; then deploy, connect, screenshots | `step-01-hello-world/VERIFICATION.md`, `claude.png`, `chatgpt.png` | verified | Deployed; works in claude.ai and ChatGPT; screenshots committed; tag `step-01-done` on c84c929 pushed by Naila (verified with git ls-remote) |
| 02 | Step 02: Designing Good Tools | `step-02-tool-design/README.md` (read in full) | Notes toolset `list_notes`, `get_note`, `create_note`, `delete_note` in Workers KV (binding NOTES); bad vs good design compared | Checklist: code pushed; no secrets; deployed `/mcp` works; works in Claude and ChatGPT; `claude.png`, `chatgpt.png` showing the right notes tool chosen; NOTES starts with live URL; tag `step-02-done` | `src/server.ts`, `src/notes.ts`, `src/bad-design.ts`, `DESIGN-COMPARISON.md`, `wrangler.jsonc`, `test/mcp.test.ts` | typecheck; 11 tests (KV persistence across requests, category filter, cursor paging, delete twice, validation, quoted untrusted text); Inspector flow | `step-02-tool-design/VERIFICATION.md`, `claude*.png`, `chatgpt.png` | verified | Deployed with KV; works in Claude and ChatGPT; tag `step-02-done` on df667fe confirmed with git ls-remote |
| 03 | Step 03: Resources and Prompts: The Other Two MCP Primitives | `step-03-resources-and-prompts/README.md` (read in full) | Notes as `note://{id}` resources (list, read, list-changed notification on create/delete) plus `summarize_notes` prompt with optional tag; NOTES explains primitives, prompts vs skills, tool/resource/prompt review | Checklist: code pushed; no secrets; deployed `/mcp` works; works in Claude; works in ChatGPT or NOTES records how ChatGPT shows resources/prompts; `claude.png`, `chatgpt.png` showing a note attached as a resource and the prompt run (or Inspector); NOTES starts with live URL; tag `step-03-done` | `src/resources.ts`, `src/prompts.ts`, `src/handler.ts`, `src/server.ts`, `src/notes.ts`, `wrangler.jsonc`, `test/mcp.test.ts` | typecheck; 27 tests (template, paginated list over 60+ notes, cursor checks, read, deleted, malformed IDs, completions, prompt list/get/tag/refusal, listen-stream notifications); Inspector CLI; cross-request curl check | `step-03-resources-and-prompts/VERIFICATION.md` | verified | Deployed (7a4b675f); tested in claude.ai and ChatGPT; screenshots committed; tag `step-03-done` on 028fc56 confirmed with git ls-remote. SDK 2.4.0 template list ignores cursors, so resources/list is our own paginated handler; notifications only reach listeners on the same Worker copy |
| 04 | Step 04: Adding Authorization with Better Auth and D1 | `step-04-auth/README.md` | Sign-in, company and role per user, notes keyed by company and user, admin-only `list_company_members` | Read in full; milestone defence | | | | not started | Defence video required |
| 05 | Step 05: Relational Databases and Normal Forms with Neon | `step-05-relational-databases/README.md` | Neon 3NF sales schema, `describe_schema`, `answer_business_question`, `compare_designs` | Read in full | | | | not started | Needs Naila's Neon account |
| 06 | Step 06: Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security | `step-06-neon-production/README.md` | `list_orders`, `get_sales_summary`, `create_order` via Hyperdrive, RLS on every table | Read in full | | | | not started | |
| 07 | Step 07: Multi-Tenant MCP Servers and Databases | `step-07-multi-tenancy/README.md` | `TENANCY.md`, tenant module, tenant router, cross-tenant tests | Read in full | | | | not started | |
| 08 | Step 08: Search by Meaning with pgvector: Answers That Cite or Abstain | `step-08-semantic-search-pgvector/README.md` | pgvector passages, `search_sales_policy` that cites or abstains, question set in CI | Read in full; milestone defence | | | | not started | Defence video required |
| 09 | Step 09: Generative UI with MCP Apps | `step-09-generative-ui-mcp-apps/README.md` | Orders table, sales chart, order-entry form widgets | Read in full | | | | not started | |
| 10 | Step 10: Skills over MCP | `step-10-skills-over-mcp/README.md` | `monthly-sales-review` and per-company `company-playbook` skills, `update_company_playbook` | Read in full; milestone defence | | | | not started | Defence video required |
| 11 | Step 11: Per-User State with Durable Objects | `step-11-durable-objects/README.md` | `UserState` DO with draft order and rate limit; draft tools | Read in full | | | | not started | |
| 12 | Step 12: Background Work with Queues | `step-12-queues/README.md` | `bulk_import_orders`, queue consumer, `get_import_status` | Read in full | | | | not started | |
| 13 | Step 13: Durable Jobs with Cloudflare Workflows | `step-13-cloudflare-workflows/README.md` | `generate_sales_report` Workflow with start, status and approve tools | Read in full | | | | not started | |
| 14 | Step 14: Long-Running Work with Tasks | `step-14-tasks/README.md` | Report Workflow exposed as an MCP task, `TaskStatus` widget | Read in full | | | | not started | |
| 15 | Step 15: Events | `step-15-events/README.md` | `order.created` and `sales.threshold_reached` events | Read in full; milestone defence | | | | not started | Defence video required |
| 16 | Step 16: Security Hardening for MCP Servers | `step-16-security-hardening/README.md` | Hardened server and `SECURITY.md` with tests | Read in full | | | | not started | |
| 17 | Step 17: Testing, Evals and Observability | `step-17-testing-and-observability/README.md` | Test suite, `evals/` with 30 prompts, logging/tracing, CI, `OBSERVABILITY.md` | Read in full | | | | not started | Eval script uses the paid Claude API |
| 18 | Step 18: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT | `step-18-deploy-and-test/README.md` | Production deploy on a custom domain, staging and production, CI/CD, release checklist | Read in full; milestone defence | | | | not started | A custom domain may cost money |
| 19 | Step 19: Generative UI: An Intent-Driven Sales Dashboard | `step-19-generative-ui-dashboard/README.md` | Intent-driven dashboard composed from approved widgets | Read in full | | | | not started | |
| 20 | Step 20: Billing and Distribution: Charging for Your Server and Listing It | `step-20-billing-and-distribution/README.md` | Stripe test-mode plans, usage limits, `get_my_plan`, `DISTRIBUTION.md` | Read in full | | | | not started | |
| 21 | Step 21: Capstone: A Complete MCP App for a Real Client | `step-21-capstone-mcp-app/README.md` | Stockroom Inventory (or own client) from the requirements table | Read in full; graded out of 20 | | | | not started | |

## Submission form

| Item | Source | Status |
| --- | --- | --- |
| Form URL `https://forms.gle/u1m8F7UjDJxk3J9M6` | SUBMITTING §8 | First page read 2026-11-27; see docs/submission-prep.md |
| Fields per SUBMITTING.md: name and contact, where you study and roll number or student ID, fork URL, last step completed, live MCP URL of that step, optional defence video link | SUBMITTING §8 | To confirm against the live form |
| Editing allowed until the form's own deadline | SUBMITTING §8 says "you can edit your response until then" | Per SUBMITTING.md; to confirm on the live form |
| Deadline 13 December 2026, 11:59 PM PKT | The form itself | Confirmed on the form |
