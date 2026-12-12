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

## Live (12 Dec 2026, deployed version 083d9b40-1e1a-4119-b994-6a9ae5c97cc1, screenshots in `evidence/`)
Staff (member) account in Edge, admin account in Chrome, both in claude.ai. Each row is one test; the screenshot name starts with the ID.
- T1 staff `submit_purchase_order` on a draft (PO-1018), approval limit 0: `Forbidden (403): submitting a purchase order is only for company admins`, no confirmation asked, order still draft (T1a, T1b, T1c).
- T2 admin submit: wrong word in the confirmation box ("yes") did not submit (T2a, T2b); the typed order number `PO-1018` submitted it and the answer says nothing was sent to the supplier (T2c).
- T3 staff `receive_purchase_order` PO-1018: on hand 22 to 32 pcs, a `receipt` movement, no cost or total anywhere in the answer (T3a, T3b, T3c).
- T4 staff sale of 2 pcs: 32 to 30 (T4).
- T5 staff `record_stock_movement` with `unit_said` "box" for a product counted in pcs: the server refused, nothing recorded, stock stayed 29, no new movement. Seen first with the older wording (T5a), then again after the plainer wording was deployed (T5b, T5c, T5d).
- T6 staff damaged 1 pcs recorded (reason `damaged`). It was recorded twice because the test message was sent twice by mistake (a test instruction error, not a server fault; no investigation of idempotency was done), taking stock to 28 (T6a, T6b).
- T7 staff `adjustment` of +1 corrected it to 29; the movements list keeps both damaged rows and adds the adjustment (T7a, T7b).
- T8 staff `update_company_settings` and `read_audit_log` were refused by the server with 403 (T8a, T8b).
- Raw tool responses were checked for money in the expanded tool boxes (no cost, amount or total); the same is asserted in `money.test.ts` for the text and the structured data.
- Not an access-token test: the "stolen token" case in `staff-flow.test.ts` uses an admin's confirmation token, not a sign-in access token.

## Checked on 12 Dec 2026 after the review fixes (in a clean scratch install, not on the live server)
- `npm ci` with the committed lockfile, then typecheck (0 errors), the architecture check (9 rules) and 132 tests: passed. The live Worker was not redeployed or re-tried at the time of writing; the live checks must be done again after the deploy.

## Not verified
- Staging does not exist yet (placeholder ids in `wrangler.jsonc`).
- In ChatGPT only the companies list and the dashboard were tried; the other tools, widgets and the cancel confirmation were not. The reorder widget's order buttons were seen but not clicked.
- Staff in ChatGPT was not tried live (staff were tried in claude.ai only). Admin screens in ChatGPT: see "Screens checked on 12 Dec 2026" below.
- `npm run evals` was never run (it costs money and needs an `ANTHROPIC_API_KEY`), so `evals/eval-baseline.json` still says 0. Set it to the score you measure.
- The GitHub Actions workflow has never run.
- Trace spans were never seen in the Cloudflare dashboard.
- Expired tokens and tokens for another audience are not tested (SECURITY.md risk 8).
- The unit tests still use PGlite in place of Postgres; the live runs above used the real Neon branch `step-21` through Hyperdrive.


## Screens checked on 12 Dec 2026 (admin account, screenshots in `evidence/`)

| ID | Client | Screen | Result |
| --- | --- | --- | --- |
| C1 | ChatGPT | Low-stock list (stock widget) | 8 low products, units pcs/pack/set/box shown (C1a, C1b) |
| C2 | ChatGPT | Supplier-wise reorder widget | 4 suppliers, total Rs 281,800; "Create draft order" buttons seen, not clicked, no order created (C2a to C2c) |
| C3 | ChatGPT | Dashboard, first try | Numbers right; the "Closest to running out" table had no unit column (C3a to C3d) |
| C4 | Claude | Dashboard | Numbers right and the unit column shown (C4a to C4c) |
| C5 | ChatGPT | Dashboard after redeploy of commit 169dbfa and Refresh tools | Unit column shown (C5a to C5d) |
| C6 | Claude | Supplier-wise reorder plan (widget, then the model also opened the dashboard) | 8 products from 4 suppliers, Rs 281,800, units on every quantity; draft buttons not clicked; the summary says only an admin submits (C6a to C6e) |
| C7 | Claude | Stock list (stock widget), deploy 674d125a from commit 2f1570f | Header reads "8 products, 8 low, stock worth Rs 54,210 (these products only)"; unit on every quantity in the widget (C7a, C7b) |

Notes:
- A stock list tried earlier the same day showed the header without "(these products only)". The deployed version at that time did not yet have that change; why it was not deployed is not confirmed. After the redeploy the label appeared (C7).
- In C7b the table Claude itself wrote under the widget shows numbers without units. That table is the model's own writing; the widget and the tool text carry the units.
- The missing unit column in C3: the tool data, the served widget and Claude all had the unit. The cause of the ChatGPT result is NOT confirmed. After the widget addresses were versioned (`.v2.html`) and the tools refreshed, ChatGPT showed the column. That fits an old copy kept by the host, but it was not proven, because two things changed at once (new addresses and a refresh).
- Rs 54,210 on the C1 stock list is the stock value of the 8 low-stock products only (the matching products). Rs 532,015 on the dashboard is the value of the whole stock (20 products). They are different numbers, not a contradiction. The stock list now says "for these matching products only".
- In C2 the total Rs 281,800 is the sum of the four supplier totals.
- The two open orders (PO-1013, PO-1001) and 8 low products with 0 on order are consistent: the open orders are for products that are not in the low list.
