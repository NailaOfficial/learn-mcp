# Step 21 security notes: Stockroom Inventory MCP server

Threat model, then each risk with its fix and the test that proves it. Tests: `test/worker/tenancy.test.ts` (cross-tenant, injection, logs, confirmation), `test/worker/inventory.test.ts` (roles, limits, confirmation), `test/worker/auth.test.ts` and `test/db/rls.test.ts`. Run them with `npm test`.

## Assets

- Each company's products, supplier terms, stock history and purchase orders (Neon, one `org_id` per row, row-level security).
- Who belongs to which company and their role (D1, Better Auth).
- The tokens people connect with and the secrets that sign things (`BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, the Neon connection strings).
- Things that cost money or can't be undone: submitting a purchase order (a promise to a supplier), receiving one (stock changes), cancelling one, changing the approval limit.

## Attackers

1. A signed-in member of company A who tries to reach company B (guessed PO numbers or SKUs, a company ID in the arguments, shared caches).
2. A member who tries admin actions (submit any order, cancel a submitted order, change settings).
3. Someone who writes text the server later shows to a model: a purchase order note, a supplier note, the company playbook (prompt injection).
4. A person with an old or copied token, or someone removed or demoted a moment ago.
5. A model that acts without asking the person (it says "the user agreed").
6. A caller that loops, or two clients that press the same button at once.

## Entry points

`/mcp` (tools, resources, skills), the Better Auth endpoints and pages, the `UserState` Durable Object (counters only).

## Risks, ranked, with fix and proof

| # | Risk | Fix | Test that proves it |
| --- | --- | --- | --- |
| 1 | Cross-company data leak | The company comes only from the verified token. Row-level security is forced on every business table, set per transaction. No tool takes a company or user ID. KV keys and Durable Object names start with the company. | `tenancy.test.ts` (two companies with the same SKUs and PO-1001; guessed PO numbers; ignored `orgId` argument; rows checked as the connector), `rls.test.ts`, `matrix.ts` |
| 2 | A cancellation happens because the model, or text steering it, said "yes" | `cancel_purchase_order` asks the USER through the server (`src/confirm.ts`): they type the PO number. Elicitation where the client supports it, a sealed two-call token where not. | `inventory.test.ts` (asked, wrong word cancels nothing, right word cancels, audit rows); `tenancy.test.ts` (a token for one order can't cancel another) |
| 3 | A confirmation is changed, replayed or used by someone else | `requestState` and the fallback token are one sealed value (SDK v2 `createRequestStateCodec`): signed, 5 minute expiry, bound to company and user. Our code also checks the tool and a digest of the arguments. The token holds no company or user ID. | `tenancy.test.ts` (token for another order; another user; no IDs in the token body). Expiry is the SDK's own check; I did not write a test that waits 5 minutes. |
| 4 | Text written by outsiders is treated as instructions | The tools that return such text say so in their descriptions (one central sentence in `createServer`). The server never acts on text in data: every action needs a tool call, and cancelling also needs the user's typed word. The playbook is served as quoted data. Widgets never write HTML from data. | `tenancy.test.ts`: descriptions carry the note, an instruction in a PO note and in a supplier note changes nothing, the playbook stays a quoted line, SQL in a note is stored as text, no widget source uses `innerHTML` |
| 5 | A member does what only an admin may | Role is re-read from D1 on every request. A member can never submit a purchase order (the owner's final say; the tool refuses before it asks anything, and a second check sits in `submitPo`), cannot cancel a submitted order and cannot change settings. Submitting also needs the admin to type the order number. | `staff-flow.test.ts` (staff refused even with the right confirmation; admin wrong or missing confirmation submits nothing), `inventory.test.ts` (member refused at any limit, member cancel refused, settings refused), `auth.test.ts` (removed, demoted) |
| 6 | Two people press the same button | State changes are `UPDATE ... WHERE status = ANY(...)`, so only one wins; stock takes `FOR UPDATE` so two sales can't both take the last units; `request_ref` makes create idempotent. | `inventory.test.ts` (two receives add stock once; two sales at the limit; same `request_ref` makes one order) |
| 7 | Stock goes wrong silently | On hand is never stored; it is the sum of `stock_movements`. The connector role can only INSERT and SELECT movements and audit rows (no UPDATE, no DELETE). No negative stock. | `migrations.test.ts`, `rls.test.ts` (grants), `inventory.test.ts` (sale over on-hand refused) |
| 8 | Bad or foreign tokens | Signature, issuer, expiry and audience are checked before any tool runs; the `inventory` scope is required; the raw token is never passed on. | `auth.test.ts`: made-up token, edited token, token without the scope. I did not test an expired token or a token for another audience (Better Auth's verifier checks both; I could not mint those tokens in the test runtime). This is a gap. |
| 9 | Secrets in code, logs or results | Secrets are Wrangler secrets or `.dev.vars` (git-ignored). Logs hold IDs and outcomes only; the audit log never holds arguments. `npm run secrets:check` runs in CI. | `tenancy.test.ts` logs test (a marker in an argument, the token and both secrets never appear in logs) |
| 10 | A loop hammers the server | 20 writes and 120 reads a minute for each person, counted exactly in a Durable Object (`UserState`). Reads never use up writes. | `inventory.test.ts` limits tests |
| 11 | Nobody can tell who did what | One log line per tool call (tool, company, user, request ID, outcome, milliseconds), and an `audit_log` table for submit, receive and cancel (asked, confirmed, refused, done). Admins read it with `read_audit_log`. | `inventory.test.ts` audit rows, `rls.test.ts` and `matrix.ts` for the table |

## Decision: scopes per tool

I did not add finer scopes (for example `inventory:write`). The real permission check is the person's role in the database, read on every call. A scope would only say what the token said when it was issued and can't know someone was demoted a second ago.

## What the model can and can't do on its own

- Read tools: allowed, 120 a minute.
- Stock movements, creating a draft order: allowed, 20 writes a minute. They are recorded with who and when, and a wrong movement is corrected with a new adjustment (history is never rewritten).
- Submit: admins only, whatever the total (a member is refused with a 403 and the order stays a draft). Receive: members and admins. Both are audited. A member may cancel a draft but not a submitted order; the status is checked again in the same database statement that cancels.
- Cancel: only after the user types the PO number. With elicitation the client shows the form. Without it, the two-call fallback is weaker, because a model could pass the token and the word without asking. The tool description tells it not to, and the audit log shows every ask and answer. It is a fallback, not a guarantee.

## Rotating each secret

- `REQUEST_STATE_SECRET`: `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put REQUEST_STATE_SECRET`. Open confirmations stop working; people ask again.
- `BETTER_AUTH_SECRET`: same command with that name. Everyone signs in again.
- Neon owner string: reset the role password in the Neon console, update `.dev.vars` and run `npm run db:connector` again to refresh Hyperdrive.

## Known gaps (honest)

- No test for an expired token or a token for another audience (risk 8).
- The fallback confirmation can be forged by a model that ignores its instructions.
- `audit_log` is never purged.
- The audit "done" row is written after the action; if the database is down at that moment the log line exists but the row doesn't.
- Nothing here was tried live in Claude or ChatGPT by the code author; whether each client declares elicitation decides which confirmation path it gets.
