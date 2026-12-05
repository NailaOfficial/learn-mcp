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

- **Shared tier (default): shared tables with forced RLS** in database `neondb` on Neon branch `step-11`. Every small distributor goes here. Cheap, instant onboarding, one migration run.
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
