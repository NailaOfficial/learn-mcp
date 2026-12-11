# Step 21 verification (evidence and honest gaps)

Status: code and docs written 8 Dec 2026; client changes (money hidden from staff, damaged stock) added 11 Dec 2026. NOT deployed. No live test in Claude or ChatGPT.

## Automated (all run locally, `npm test`)
- `test/db/migrations.test.ts`, `test/db/rls.test.ts`: the four migrations apply; every business table has forced row-level security; the connector role can only insert and select `stock_movements` and `audit_log`; checks on sign, reason and PO status.
- `test/worker/inventory.test.ts`: the tool list and annotations (no tool takes a company or user ID); product lists, pages, filters and the low flag counting what is on order; stock movements (no negative stock, two sales at the limit); reorder suggestions; purchase orders (draft, wrong supplier, unknown or repeated SKU, `request_ref` idempotency, submit, receive once, two people receiving at once); the approval limit by role; cancelling with the typed PO number; the dashboard; the 20 writes and 120 reads a minute limits.
- `test/worker/tenancy.test.ts`: two companies with the same data never mix, smuggled company arguments, rows checked as the connector, per-company audit log and playbook, the enterprise-tier database, prompt injection in notes and the playbook, logs without arguments or secrets, the sealed confirmation, widget sources and resources.
- `test/worker/auth.test.ts`: sign-in, scope, removed and demoted users, per-company data.
- `test/worker/money.test.ts` (11 tests, 11 Dec 2026): as a member, every tool that can return money is called and neither the structured result nor the text holds a price, total or stock value (a staff member can still create, view, list, submit and receive orders); the admin still sees them; a promoted member sees them on the next call; and a damaged movement is recorded with its own reason, person, note and audit row, refused above the stock on hand, not counted as a sale, and cannot be edited or deleted. Mutation check: with the role forced to admin, 5 of the 11 tests fail, so they do catch a leak. Full suite: 117 passed.
- `test/worker/tool-snapshot.test.ts` and `evals-core.test.ts`: the tool definitions match `evals/tools.snapshot.json`, and the 26 eval prompts name real tools and arguments.
- `npm run check:architecture` (9 rules) and its self-test, `npm run secrets:check`, `tsc`, the widgets build.

## Not verified
- Any real deploy: the `TODO-...` ids in `wrangler.jsonc` are placeholders until the resources exist.
- Anything in Claude or ChatGPT: the four widgets, whether each client sends the elicitation form or uses the fallback, the reorder widget's order button, the weekly-reorder-review skill.
- `npm run evals` was never run (it costs money and needs an `ANTHROPIC_API_KEY`), so `evals/eval-baseline.json` still says 0. Set it to the score you measure.
- The GitHub Actions workflow has never run.
- Trace spans were never seen in the Cloudflare dashboard.
- Expired tokens and tokens for another audience are not tested (SECURITY.md risk 8).
- The Neon branch and Hyperdrive config for this step do not exist yet; PGlite stands in for Postgres in tests.
