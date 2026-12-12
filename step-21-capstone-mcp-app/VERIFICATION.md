# Step 21 verification (evidence and honest gaps)

Status: code and docs written 8 Dec 2026; client changes (money hidden from staff, damaged stock) added 11 Dec 2026. Deployed 11 Dec 2026 as `learn-mcp-step-21` and tried live in Claude and ChatGPT the same evening (see Live below).

## Automated (all run locally, `npm test`)
- `test/db/migrations.test.ts`, `test/db/rls.test.ts`: the four migrations apply; every business table has forced row-level security; the connector role can only insert and select `stock_movements` and `audit_log`; checks on sign, reason and PO status.
- `test/worker/inventory.test.ts`: the tool list and annotations (no tool takes a company or user ID); product lists, pages, filters and the low flag counting what is on order; stock movements (no negative stock, two sales at the limit); reorder suggestions; purchase orders (draft, wrong supplier, unknown or repeated SKU, `request_ref` idempotency, submit, receive once, two people receiving at once); the approval limit by role; cancelling with the typed PO number; the dashboard; the 20 writes and 120 reads a minute limits.
- `test/worker/tenancy.test.ts`: two companies with the same data never mix, smuggled company arguments, rows checked as the connector, per-company audit log and playbook, the enterprise-tier database, prompt injection in notes and the playbook, logs without arguments or secrets, the sealed confirmation, widget sources and resources.
- `test/worker/auth.test.ts`: sign-in, scope, removed and demoted users, per-company data.
- `test/worker/money.test.ts` (11 tests, 11 Dec 2026): as a member, every tool that can return money is called and neither the structured result nor the text holds a price, total or stock value (a staff member can still create, view, list, submit and receive orders); the admin still sees them; a promoted member sees them on the next call; and a damaged movement is recorded with its own reason, person, note and audit row, refused above the stock on hand, not counted as a sale, and cannot be edited or deleted. Mutation check: with the role forced to admin, 5 of the 11 tests fail, so they do catch a leak. Full suite: 117 passed.
- `test/worker/tool-snapshot.test.ts` and `evals-core.test.ts`: the tool definitions match `evals/tools.snapshot.json`, and the 26 eval prompts name real tools and arguments.
- `npm run check:architecture` (9 rules) and its self-test, `npm run secrets:check`, `tsc`, the widgets build.

## Live (11 Dec 2026, admin account, screenshots `claude.png` and `chatgpt.png`)
- Claude (claude.ai, connector "Stockroom Step 21", seeded sample inventory): companies listed (one company, admin); the dashboard widget rendered (20 products, 9 at or under reorder point, 1 open order); the `weekly-reorder-review` skill loaded and its `REVIEW-FORMAT.md` was read after the client asked permission; five draft purchase orders were created (none submitted) and the reorder widget rendered with its order buttons; a damaged movement of 3 boxes moved stock from 20 to 17 with reason `damaged`; the audit log showed that entry (tool, outcome, `damaged PEN-BK-10 -3`, user id, no free text); cancelling a draft asked for the typed PO number first and then cancelled it.
- ChatGPT (plugin "Stockroom Step 21"): connected; companies and the dashboard widget worked (stock value 528,585 after the damaged movement).
- Staff (member) live test, 11 Dec 2026: a second account (invited as `member` with `invite_member`, accepted at the invitation link, connected from a separate browser) chose the admin's company. `list_my_companies` showed the role as member. `list_products` returned SKU, product, supplier, on hand, on order and reorder point, with no cost column and no stock value (`claude-staff-products.png`). The same staff member created draft PO-1007 and opened it: the card shows SKU, product and quantity only, with no unit cost, amount or total (`claude-staff-po.png`).
- Known issue, cause not found: on the company-choice page the first click showed "Failed to fetch" once in ChatGPT and twice in Edge (the connector stayed "not active"); starting the connect again from the Plugins page and waiting for the list to load worked each time. Not reproduced in a test; the page code is the same as in step 20.

## Not verified
- In ChatGPT only the companies list and the dashboard were tried; the other tools, widgets and the cancel confirmation were not. The reorder widget's order buttons were seen but not clicked.
- Staff in ChatGPT was not tried live. Staff submit is now refused at any total (admin-only submit, 12 Dec); it is in the tests (`staff-flow.test.ts`) and the live staff test is still to be done.
- `npm run evals` was never run (it costs money and needs an `ANTHROPIC_API_KEY`), so `evals/eval-baseline.json` still says 0. Set it to the score you measure.
- The GitHub Actions workflow has never run.
- Trace spans were never seen in the Cloudflare dashboard.
- Expired tokens and tokens for another audience are not tested (SECURITY.md risk 8).
- The unit tests still use PGlite in place of Postgres; the live runs above used the real Neon branch `step-21` through Hyperdrive.
