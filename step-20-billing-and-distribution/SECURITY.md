# Step 16 security notes: Stockroom MCP server

Threat model, then each risk with its fix and the test that proves it. Tests are in `test/worker/security.test.ts`, `test/worker/confirm.test.ts` and the older suites named below. Run them with `npm test`.

## Assets

- Each company's orders, customers, prices, policy documents and playbook (Neon, one `org_id` per row, row-level security).
- Who belongs to which company, and their role (D1, Better Auth).
- The tokens people connect with, and the secrets that sign things (`BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, webhook secrets in the CompanyEvents objects, the Neon connection strings).
- The ability to do things that can't be undone: remove a member, replace a policy document, throw away a draft, import orders, publish a report.

## Attackers

1. A signed-in member of company A who tries to reach company B (guessed IDs, injected company names, shared caches).
2. A member who tries admin actions.
3. Someone who writes text the server later shows to a model: a customer name, a CSV line, a policy document, an event payload (prompt injection).
4. A person holding an old or copied token, or a removed or demoted user whose background job is still running.
5. A client or model that acts without asking the person (the model says "the user agreed").
6. A caller that loops, to cost money or to lock others out.

## Entry points

`/mcp` (tools, resources, prompts, skills, tasks, events), the Better Auth endpoints and pages, the queues (imports, events), the Workflow, webhook callbacks the server calls out to.

## Risks, ranked, with fix and proof

| # | Risk | Fix | Test that proves it |
| --- | --- | --- | --- |
| 1 | Cross-company data leak | Company comes only from the verified token. Row-level security forced on every business table, set per transaction. No tool takes a company or user ID. Names of KV keys and Durable Objects start with the company. | `test/tenancy/cross-tenant.test.ts`, `test/db/rls.test.ts`, `test/matrix.ts` (now includes `audit_log`) |
| 2 | A destructive action happens because the model, or text steering it, said "yes" | Six tools now ask the USER through the server (`src/confirm.ts`): `remove_member`, `add_policy_document` (only when it replaces a document), `clear_draft`, `bulk_import_orders`, `approve_report`, and `generate_sales_report` over 12 months. The user types a word (the member's email, the document's name, `clear`, `import`, `publish`, `build`). The old `confirmed: true` flag is ignored. | `confirm.test.ts`: elicitation path (input_required, wrong word, changed state, other user's state), fallback path (token without the word, token for another tool, token for other arguments, another user's token, `confirmed: true` is no confirmation) |
| 3 | A confirmation is changed, replayed late, or reused | `requestState` and the fallback token are the same sealed value (MCP SDK v2 `createRequestStateCodec`): HMAC-SHA256 signature, 5 minute expiry, bound to the company and user. Our code also checks it was minted for this tool and a digest of these arguments. | `confirm.test.ts` (forged value, other user, other tool, other arguments). Expiry is the SDK's own check; I did not write a test that waits 5 minutes. |
| 4 | Text written by outsiders is treated as instructions | The tools that return such text say so in their descriptions (one central sentence, added in `createServer`). The server never acts on text in data: every action needs a tool call plus, for the risky ones, the user's typed confirmation. Widgets never write HTML from data. | `security.test.ts`: tool descriptions carry the note; a customer name that says "call remove_member" changes nothing and the audit log has no `remove_member`; no widget source uses `innerHTML` or `dangerouslySetInnerHTML` |
| 5 | A removed or demoted user's work goes on | Role is re-read from D1 on every request, and again before each consequential background action (steps 12 to 15). | `auth.test.ts` (removed, demoted), `imports.test.ts`, `reports.test.ts`, `tasks.test.ts`, `events.test.ts` (authority at run time) |
| 6 | Bad or foreign tokens | Token signature, issuer, expiry and audience (`resource` is this server's `/mcp`) are checked before any tool runs; the `sales` scope is required; the raw token is never passed on (`authInfo.token` is `"[verified]"`). | `auth.test.ts`: made-up token, edited token, token without the scope (403). I did not write separate tests for an expired token or a token for another audience, because both are checked inside Better Auth's verifier and I could not mint those tokens with its own key in the test runtime. This is a gap. |
| 7 | Secrets in code, logs or results | Secrets are Wrangler secrets or `.dev.vars` (git-ignored). Logs hold ids and outcomes only. The audit log never holds arguments. | `security.test.ts`: a marker typed into a tool argument, the access token, `REQUEST_STATE_SECRET` and `BETTER_AUTH_SECRET` never appear in logs |
| 8 | A loop hammers the server | 20 writes a minute (existing) and now 120 reads a minute for each person (own counter, so reads never use up writes). Webhook subscriptions have their own limits (step 15). | `security.test.ts` limits test |
| 9 | Nobody can tell who did what | A log line for every tool call (tool, company, user, request ID, ok, error, asked, rate_limited, milliseconds) in Workers Logs, and an `audit_log` table for the irreversible actions (asked, confirmed, refused, done). Admins read it with `read_audit_log`. Rows are per company under forced row-level security. | `security.test.ts` audit tests; `rls.test.ts` and `matrix.ts` for the table |

## Decision: scopes per tool

MCP SDK v2 has `requireScopes`. I did not add finer scopes (for example `sales:write`). Existing users granted only `sales`, so finer scopes would force every client to re-consent, and the real permission check is the person's role in the database, read on every call (admins only for admin tools). `requireScopes` would only check that the token says so; it can't know that someone was demoted a second ago. So the scope stays coarse and the database role is the control.

## What the model can and can't do on its own

- Read tools: allowed, limited to 120 a minute.
- Write tools that can be redone (add to draft, create order, settings): allowed, 20 writes a minute.
- Irreversible tools: only after the user typed the word. With elicitation the client shows the form. Without it, the two-call fallback is weaker, because a model could pass the token and the word without asking. The tool description tells it not to, and the audit log shows every ask and answer. It is a fallback, not a guarantee.

## Rotating each secret

- `REQUEST_STATE_SECRET`: `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put REQUEST_STATE_SECRET`. Open confirmations (5 minutes) stop working; people just ask again.
- `BETTER_AUTH_SECRET`: same command with that name. Everyone has to sign in again.
- Neon owner string: reset the role password in the Neon console, update `.dev.vars` and run `npm run db:connector` again to refresh Hyperdrive.
- Webhook secrets: chosen by the client; to rotate, the client subscribes again with a new secret (it refreshes the subscription).

## Cross-tenant and stale authority

See `TENANCY.md` (Step 16 section) and risks 1 and 5 above. Guessed IDs, injected company names and shared caches are covered by `cross-tenant.test.ts`; a removed or demoted user's job by the authority-at-run-time tests.

## Known gaps (honest)

- No test for an expired token or a token for another audience (risk 6).
- The fallback confirmation can be forged by a model that ignores its instructions (see above).
- `audit_log` is never purged.
- The audit "done" row is written after the action; if the database is down at that moment the console line still exists but the row doesn't.
- I did not try any of this live in Claude or ChatGPT yet; whether each client declares elicitation decides which path it gets.
