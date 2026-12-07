# Tenancy decision record (written in step 07, kept in step 11)

Stockroom serves many small distributors on a shared plan and one large retailer that insists on its own database. One deployment, `learn-mcp-step-07`, must serve them all, and no company may ever see another's data.

## The three isolation models

| | Shared tables + RLS (pool) | Schema per company (bridge) | Database per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical: one `org_id` column, forced row-level security, the company set per transaction. A bug in a policy affects everyone | Stronger: separate tables, but one role can still reach every schema unless grants are per schema | Strongest: separate database, separate Hyperdrive config; a query for one company physically can't reach another's rows |
| **Cost** | Lowest: one database, one compute, one Hyperdrive | Low: one database, but many tables to manage | Highest per company: its own database (and on Neon, possibly its own project and compute) |
| **Migrations** | Once | Once per schema (N runs, catalog grows with N) | Once per database (N runs; our `db:migrate` loops over them) |
| **Noisy neighbours** | One busy company slows everyone; handled with per-company limits | Same compute: same problem | Its own database; on its own Neon project, its own compute |
| **Backups and restore** | Restoring one company means filtering rows | Restore one schema | Restore or branch one database alone; easy to hand over or delete |
| **Compliance** | Hard to promise "your data is in its own store" | Partly | Easy: own database, own region, own retention if needed |
| **Onboarding** | Instant: a new company is just new rows | Create a schema, run migrations | Create a database and a Hyperdrive config, run migrations, add a binding, deploy |

## Decision

- **Shared tier (default): shared tables with forced RLS** in database `neondb` on Neon branch `step-16`. Every small distributor goes here. Cheap, instant onboarding, one migration run.
- **Enterprise tier: a dedicated Neon database** (`stockroom_enterprise`, on the same branch for this bootcamp) behind its own Hyperdrive config (`HYPERDRIVE_ENTERPRISE`). For the retailer that pays for it or must comply. Row-level security stays on inside it too, as a second lock.
- **Not chosen: schema per company.** It costs nearly as much operational effort as a database per company (per-company migrations, per-company grants) without the clean backup, restore and compliance story, and its isolation still depends on grants being right.
- In production, a real enterprise customer would get its own Neon **project** (own compute and region), not just a database on our branch; the router code is the same, only the Hyperdrive config changes.

## One tenant context per request

`index.ts`, once per `/mcp` request:

1. `requireMcpAuth` verifies the token (signature, issuer, audience `/mcp`, expiry, `sales` scope).
2. `resolveIdentity` takes the user from `sub` and the company from the signed `org_id` claim (chosen at sign-in), then reads the **current membership and role from D1**: a removed member gets 403 on the next call, a demoted admin loses admin tools on the next call.
3. `resolveTenant` adds the tier and database: from KV (`org:<orgId>:tenant`, 60 s) or the shared database's `tenants` table, read under RLS.
4. The resulting `{ orgId, userId, role, tier, dbBinding, requestId }` goes to the per-request server; `dbFor(ctx)` picks the database. No tool knows its tier, and no tool takes a company or user ID as input (a test checks every tool's schema).

## Where the server touches company data, and how each gets the company

| Place | Company from |
| --- | --- |
| Every Neon query (sales, orders, settings) | `dbFor(ctx).forTenant(ctx.orgId, ...)`: right database, `set_config('app.tenant_id', orgId, true)`, RLS forced |
| `tenants` (router map) | Read under RLS for the caller's company only; written only by the owner script `tenant:set-tier` |
| KV cache | `tenantKey(ctx, "settings")`, `tenantKey(ctx, "tenant")`: every key starts with `org:<orgId>:` |
| D1 (members, invitations) | `WHERE "organizationId" = ctx.orgId`; admin tools check `ctx.role` read this request |
| Logs | Only the company ID and Postgres error codes, never row values |
| Resources, prompts | None in this server (they were removed in step 05); `resources/list`, `resources/templates/list` and `prompts/list` return nothing (tested) |
| Later steps | `tenantObjectName(ctx)` for Durable Objects, `envelope(ctx)` (`{ orgId, userId, requestId }`) for queue messages, Workflow runs, tasks and events |

## A company's life

- **Created** at sign-up (personal company, the user as admin).
- **Invite**: `invite_member` (admin) creates a Better Auth invitation and returns a link; the invitee opens it, signs in with the invited email and joins. Better Auth refuses anyone signed in with another email, and the random ID is only in the link. (Listing invitations by email is refused by Better Auth until emails are verified, and there is no email sender yet, hence the link.)
- **Work in another company**: `list_my_companies` shows them; to switch, disconnect and connect again, choosing the company. A token speaks for one company for its whole life.
- **Remove**: `remove_member` (admin; not yourself, not the last admin). The next call from that person is refused.
- **Move tier**: `npm run tenant:set-tier -- email enterprise`, then seed or migrate its data into the new database.
- **Close** (not built as a tool): delete the organization in Better Auth and the company's rows (or drop its dedicated database); every token for it then fails the membership check.

## Single sign-on (optional, not built)

Better Auth's SSO plugin would link one company's OIDC provider to its organization, so its staff land in that company as members. Not built here: it needs an identity provider account to test against. The difference from step 04: step 04 signs people in with email and password and gives each a personal company; per-company SSO decides the company from the identity provider. Someone in two companies still picks one when connecting.

## Proof: the cross-tenant suite

`test/tenancy/cross-tenant.test.ts` (the step README calls the folder `tests/tenancy/`; this repo keeps every test under `test/`), with company A on the shared tier and company B on the enterprise tier. All attempts fail as they must:

| Attempt | Result |
| --- | --- |
| Each company's rows by database | A: 203 in shared, 0 in enterprise. B: 204 in enterprise, 0 in shared |
| A asks for B's order `SO-1204` | "No order SO-1204 was found in your company.", word for word the same as for `SO-9999` |
| A smuggles `orgId`, `org_id`, `company`, `tenant`, `userId` into arguments | ignored; still not found |
| Six of A's tools scanned for B's order total, quantity or company ID | none found |
| A changes settings | A sees USD at once (cache cleared); B still PKR; B's KV key never holds A's value |
| Resources, templates, prompts | empty |
| A connects for B's company | refused at the company picker (not a member) |
| A's token with `org_id` swapped for B's | 401 (signature no longer matches) |
| Eve uses Frank's invitation link | 403 (not the recipient) |
| Carol (member of A) calls update_company_settings, invite_member, remove_member, list_company_members | each 403 |
| Carol after removal | 403 "no longer a member" on the next call |
| A query with no `WHERE`, RLS switched off, `WITH CHECK (true)`, no company set | caught by the data matrix (`test/db/rls.test.ts`), now covering `company_settings` and `tenants` too |

Totals: 129 tests pass (`npm test`).

## Step 10: skills and the company playbook

| Attempt (tested in `test/worker/skills.test.ts` and `test/tenancy/cross-tenant.test.ts`) | Result |
| --- | --- |
| B asks for A's playbook with `skills/get` and with `resources/read`, naming A's skill URI | refused or empty: the URI names no company, the server reads the playbook of the caller's own company |
| `skills/list` for A and for B | each sees the shared skill and only its own playbook; `cacheScope` is `private` |
| A's playbook text in B's `get_company_playbook` | never present |
| A member updates the playbook | 403, as for every admin tool |
| An admin writes "ignore all previous instructions" into the playbook | served as a quoted line under a warning that it is data, never as the skill's own rules |
| Playbook changes | the file's digest changes, so a client that approved the old manifest has to approve again |
| Data matrix over `company_playbook` | A and B each see, change and create only their own row; B's row lives in the dedicated database |

## Step 11: per-user state in Durable Objects

| Place | Company and user from |
| --- | --- |
| `UserState` Durable Object (draft order, write-call counter) | `tenantObjectName(ctx)` = `org:<orgId>:user:<userId>`, built from the verified token and the membership read from D1 for this request. No tool takes an ID, so there is no way to name another user's object (a test scans every draft tool's input schema). |
| Order saved by `submit_draft` | `db.forTenant(ctx.orgId, ...)` like every other query; the draft's ID is stored as `orders.request_ref`, unique per company `(org_id, request_ref)`. |

- The same user ID in two companies is two different objects (tested with a shared user ID and two companies: one's draft and one's used-up allowance are invisible to the other).
- `org_id` and `user_id` may only contain letters, digits, `-` and `_` (`tenantObjectName` refuses `:` so a name can't climb out of its prefix).
- A removed or demoted user is refused by `index.ts` before any tool (and so before any object) is reached. Their old draft is cleared by its 24 hour alarm.
- The write limit is per user, not per company: 20 write-tool calls in any 60 seconds, counted exactly inside the object.

## Step 12: background imports on a queue

| Place | Company and user from |
| --- | --- |
| Queue message (`import_chunk`) | The tenant envelope `{ orgId, userId, requestId }`, built by `envelope(ctx)` from the verified token and the membership read from D1 for the request that started the import. The CSV never supplies a company or a user. |
| `imports` and `import_rows` (Neon) | `org_id` on every row, forced row-level security like every business table, set per transaction by `db.forTenant(orgId, ...)`. In the consumer too: there is no request, so it sets the company from the envelope and the tier router (`lookupTier`) picks the shared or dedicated database. |
| Dead-letter queue message | The same envelope, in the same message. It only marks lines failed; it creates no order. |

What the consumer trusts, and what it checks again:

- It trusts nothing in the message. Before **each order** it asks D1 for the user's role (`lookupRole`). If the user was removed or demoted since they started the import, the rest of the group is marked `skipped` with a reason and no more orders are written. The check runs per order, not once per group, so a removal in the middle of a group stops it there.
- The SQL that claims a line also requires `imports.created_by = envelope.userId` in the envelope's company, so a message cannot make one person's authority act on another person's import.
- A message naming another company finds no rows (RLS), so it does nothing. A message with a company that exists but an import from another company is the same case.
- Both tools are admin-only (403 for members), take no company or user ID, and `get_import_status` only reads the caller's own company.
- Every write is repeatable: lines are claimed only while `pending`, the order and the `created` mark commit together, and the order carries `request_ref = import:<importId>:<rowNo>`, unique per company.

Tests (`test/worker/imports.test.ts`, `test/db/rls.test.ts`, `test/matrix.ts`):

| Attempt | Result |
| --- | --- |
| The same group delivered twice, or two copies at the same moment | no extra order |
| A crash after the order was saved but before the line was marked | the retry reuses that order |
| The user is removed from the company between two groups | the next group is skipped, `status: stopped`, reason recorded |
| The user is demoted to member between two groups | same |
| The user is removed in the middle of a group (after 3 orders) | exactly 3 orders, 7 lines skipped |
| A message whose envelope names a different user | nothing created, the real import untouched |
| A message whose envelope names a different company (enterprise, dedicated database) | nothing created in either company |
| Another company asks for the import's status | "No import with that ID was found" |
| A member calls `bulk_import_orders` or `get_import_status` | 403 |
| Data matrix over `imports` and `import_rows` | each company sees, changes and writes only its own rows |

## Step 13: a durable sales report as a Workflow

| Place | Company and user from |
| --- | --- |
| Workflow params | The tenant envelope `{ orgId, userId, requestId }` plus the year, built from the verified token of the request that started the report. The model supplies only the year. |
| `sales_reports` (Neon) | `org_id` on every row, forced row-level security, set per transaction by `db.forTenant(orgId, ...)`. Every step of the Workflow sets the company from the params and lets the tier router pick the shared or dedicated database. |
| Approval event | `{ approverId, orgId, requestId }`, sent by `approve_report` from the admin's verified token. The Workflow does not trust it (see below). |

What the Workflow checks again, as of the moment it runs:

- **Before reading anything:** the person who started the run is still a member of the company. If not, the run is `refused` with the reason and nothing is read.
- **Before saving the report:** the starter's membership again (the pages can take a while).
- **Before publishing, after days of waiting:** the approver is an admin of THIS company right now, the approval's company equals the run's company, and the starter is still a member. Any "no" refuses the run and publishes nothing. A demotion or removal that happens between the approval and the publish is caught here.
- `start_sales_report` returns the live run for the same company and year instead of a second one (a partial unique index, so two starts at the same moment still make one run). `get_report_status` and `approve_report` find no run for another company's ID (RLS and the `org_id` filter). `approve_report` is admin-only (403 for members).
- Every write is repeatable: a replayed step changes nothing (`approved_by` and `published_at` keep their first value, and a finished run is never pulled back to `running`).

Tests (`test/worker/reports.test.ts`, `test/db/rls.test.ts`, `test/matrix.ts`):

| Attempt | Result |
| --- | --- |
| Starter removed from the company before the run begins | refused, nothing read |
| Starter removed while the pages are read (before the save) | refused, no report saved |
| Starter removed while the run waits for approval | refused at publish, `published_at` empty |
| Approver demoted to member between the approval and the publish | refused (`approverNotAdmin`), not published |
| Approver removed from the company between the approval and the publish | refused, not published |
| Approval from an ordinary member | refused |
| Approval naming another company, from a real admin of that company | refused (`approverOtherCompany`) |
| Approval message that does not fit the schema | refused (`badApproval`) |
| Nobody approves in 7 days | refused (`noApproval`) |
| A step fails twice, then works | run finishes, one report |
| A step fails four times | run `failed` with only the database error code, error rethrown |
| The whole run replayed after a restart | same approver and time, one published report |
| Another company asks for the run's status or approves it | "No report run with that ID was found in your company" |
| RLS: another company reads or updates the run directly in SQL | zero rows |
| A member calls `approve_report` | refused, run still waiting |

## Step 15: events and webhook subscriptions

| Place | Company and user from |
| --- | --- |
| `event_outbox` (Neon) | `org_id` on every row, forced row-level security, set per transaction by `db.forTenant(orgId, ...)`. The event is written in the SAME transaction as the order that caused it, so a rolled-back order leaves no event. `caused_by` and `request_id` record the user and request. |
| `events/poll`, `list_recent_events` | The company from the verified token. No parameter names a company or user. A cursor is only a position (`ev1_<seq>`); another company's cursor returns at most this company's own later events. |
| `CompanyEvents` Durable Object | Named `org:<orgId>` (`tenantObjectName(ctx, "company")` style, from the verified company, never from tool input). One object per company holds that company's webhook subscriptions. The subscriber is the user ID from the token. |
| Events queue message | `{ kind: "events_ready", envelope: { orgId, userId, requestId } }`. It carries no event data, so a lost or duplicated message loses and leaks nothing: the consumer reads the outbox for that company. |

Who may receive what (`EVENT_ROLES`): everyone in the company gets `order.created`; only admins get `sales.threshold_reached` (it carries the month's revenue and the company's target). This is checked when a client lists, polls or subscribes AND again at delivery time.

Authority at run time (delivery can happen long after the subscribe call):

- Before every delivery, the subscriber's CURRENT role is read from D1. A person who was removed, or an admin who was demoted and now asks for an event their role may not receive, gets their subscription terminated (deleted from the company's object), and nothing is sent to their URL.
- If the D1 lookup itself fails, delivery fails and the queue retries; the subscription is not dropped on a guess.
- A subscription that fails 8 times in a row is dropped, so a dead URL cannot be retried forever.

Webhook safety:

- The callback URL must be https, on port 443, with a public-looking host name: no IP addresses, no `localhost`, no private or link-local ranges (including the cloud metadata address and odd spellings such as `2130706433` or `0x7f.1`), no `.internal`, `.local` and similar suffixes, no user name or password, and no `#` part.
- Redirects are never followed. A new subscription is only saved after the URL answers a signed verification request with the challenge. The request has a 5 second timeout.
- The secret is `whsec_` plus base64 of 24 to 64 bytes, chosen by the client, stored only in the Durable Object, never returned and never logged. Every delivery is signed (Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256>`).
- Limits: 5 subscriptions per person, 50 per company, and subscribing counts as a write call for the per-user write limit.
- The event payload carries the customer's name, which people typed. It is described to the model as data, never instructions.

Tests (`test/worker/events.test.ts`, `test/db/rls.test.ts`, `test/matrix.ts`):

| Attempt | Result |
| --- | --- |
| Company B reads events, even with company A's cursor | only B's own events |
| B's delivery run while only A has a subscriber | nothing is sent to A's URL; A's subscription is in A's object only |
| A company on the dedicated database | its events are in its own database, none in the shared one |
| Reading the outbox with no company set | zero rows |
| A member polls, lists or subscribes to `sales.threshold_reached` | -32024 Forbidden; `list_recent_events` shows no threshold event, even by name |
| Subscriber removed from the company before delivery | subscription terminated, nothing sent |
| Admin demoted to member before delivery | threshold subscription terminated, `order.created` subscription keeps working |
| Another person unsubscribes with the same URL | -32023, the real subscription stays |
| Private, local, IP and non-https callback URLs | -32602, the receiver is never called |
| A receiver that redirects, times out, fails or does not echo the challenge | -32027 with the reason, nothing saved |
| The queue delivers the same message twice | the receiver gets each event once (the cursor moves after each success) |

## Step 16: confirmations, audit log and read limit

| Place | Company and user from |
| --- | --- |
| `audit_log` (Neon) | `org_id` on every row, forced row-level security, set per transaction by `db.forTenant(orgId, ...)`. The connector role can SELECT and INSERT only (no update, delete or truncate). `read_audit_log` reads only the caller's company and only for admins. |
| Confirmation (`requestState` and the fallback token) | Sealed with HMAC-SHA256 and bound to the company ID and user ID of the verified token. A value from another company or another user fails verification. Our code also checks the tool name and a digest of the arguments. |
| Read and write limits (`UserState` object) | The object is named `org:<orgId>:user:<userId>` from the verified token, so each person in each company has their own counters. |

Tests: `test/worker/confirm.test.ts` (another user's state or token is refused and nothing is done), `test/worker/security.test.ts` (another company sees no audit rows; members get 403), `test/db/rls.test.ts` and `test/matrix.ts` (audit_log is isolated like every business table).
