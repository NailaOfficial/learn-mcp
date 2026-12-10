# Step 18 verification (evidence and honest gaps)

Live production server: https://learn-mcp-step-18.naila-mcp.workers.dev/mcp (deployed and tested on 10 Dec 2026). Same code as step 17 plus the deploy, CI/CD and test-plan files.

## Automated
- `npx wrangler deploy --dry-run` and `--env staging --dry-run` bundle and list the right bindings (staging with TODO ids).
- `npm run secrets:check` passes, and fails when a connection string or an API key is planted.
- Full suite and `tsc`: see the commit message.

## Deployment (10 Dec 2026)
- Production resources created by `docs/setup/setup-step.ps1 -Step 18`: D1 `learn-mcp-auth-18`, KV `learn-mcp-step-18-cache`, Neon branch `step-18` (parent `step-17`), two Hyperdrive configs, four queues, the Workflow, two secrets. Their ids are committed in `wrangler.jsonc` ("step-18: resource ids").
- Both Wrangler secret uploads printed a warning that several environments exist and none was named. The secrets went to `learn-mcp-step-18` (production), which is what was meant.
- Smoke test against production passed all five checks: health page, `/mcp` without a token gives 401 with a WWW-Authenticate challenge, protected resource metadata, authorization server metadata, and an unknown path gives 404 (`screenshots/smoke-test.png`).

## Test plan: a part of it was run (TEST-PLAN.md has 31 tools and 3 clients)
Run in claude.ai and in ChatGPT, as the admin of Naila Ameer's company, with one message of six requests (`claude.png`, `chatgpt.png`, and the files in `screenshots/`):

| Request | claude.ai | ChatGPT |
| --- | --- | --- |
| Which companies am I in (`list_my_companies`) | company and role admin | company and role admin |
| Revenue chart by month (`get_sales_summary`) | widget shown: 203 orders, Rs 4,869,800 | the widget did not load ("Sales summary timed out"); ChatGPT drew its own chart from the figures instead |
| Orders of Mehran Stationers (`list_orders`) | widget, 29 orders, Rs 796,350 | widget, 29 orders |
| Create an order for Quetta Corner (`open_order_form`) | order form opened with the customer filled in; no order created | same |
| Return policy (`search_sales_policy`) | Returns policy lines 3, 1 and 2, similarity 0.608, 0.581, 0.569 (threshold 0.55) | the same three lines, cited as (document, line) |
| Add 2 wireless mice, then clear the draft (`add_to_draft`, `clear_draft`) | see below | see below |

Confirmation of `clear_draft`:
- claude.ai, first attempt: I did not answer the box in time and the call failed after 122 seconds ("server asked the user a question, and no answer came"). The draft was not cleared (`screenshots/claude-confirmation-timeout.png`). This is a limit of how long the client waits, not a server fault, but it means the confirmation must be answered quickly.
- claude.ai, second attempt: the wrong word was refused ("The confirmation did not match: it must be exactly "clear". Nothing was done."), then the right word returned `Cleared true` (`claude.png`).
- ChatGPT: it showed the same confirmation form (Deny and Accept). The wrong word was refused ("Clearing failed because the confirmation did not exactly match clear; your draft remains"), then `clear` cleared the draft (`chatgpt.png`).

## Practice rollback (10 Dec 2026, production Worker, not staging)
There is no staging Worker, so the practice was done on production with a harmless change (one extra field `release: "rollback-practice"` on the health page; no data, secrets or database touched).
1. `npx wrangler versions list`: the working version before the change was `2503189e-3974-4339-9f52-0b22207d73a4`.
2. `npm run deploy` created version `9d9c6b83-e964-4603-9a02-6425b18da5e4`. The health page then showed `release : rollback-practice`.
3. `npx wrangler rollback 2503189e-3974-4339-9f52-0b22207d73a4 -m "practice rollback" -y` printed SUCCESS and the old version was at 100 percent of traffic.
4. The health page no longer showed `release`, and `npm run smoke -- https://learn-mcp-step-18.naila-mcp.workers.dev` printed "Smoke test passed" (4 checks ok).
5. The local change was undone with `git checkout src/index.ts`, so the repo and the live Worker both have the original code.
First try went wrong: I typed the placeholder `PEHLI-VERSION-ID` and then a version ID with one wrong digit (Cloudflare answered "version could not be found", code 100146). Copying the ID from `versions list` fixed it. A rollback only changes the code: Durable Objects, D1, KV and the queues were not rolled back.

## Not verified
- Claude Desktop was not tested.
- Only the six requests above were run; most of the 31 tools in TEST-PLAN.md were not run in these clients, and the member (403) rows and the multi-tool flows (report approval, removed member, two companies) were not run on this step. Earlier steps tested those flows with the same code.
- No staging environment exists, so the staging deploy and the CI/CD workflow (never run, including the production approval gate) are not verified.
- The ChatGPT widget timeout was seen once; I did not investigate why.
