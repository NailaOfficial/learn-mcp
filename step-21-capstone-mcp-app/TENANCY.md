# Tenancy decision record (written in step 07, carried into the step 21 capstone)

Stockroom Inventory serves many small distributors on a shared plan and one large retailer that insists on its own database. One deployment, `learn-mcp-step-21`, must serve them all, and no company may ever see another's data.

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

- **Shared tier (default): shared tables with forced RLS** in database `neondb` on Neon the capstone's own Neon branch. Every small distributor goes here. Cheap, instant onboarding, one migration run.
- **Enterprise tier: a dedicated Neon database** (`stockroom_enterprise`, on the same branch for this bootcamp) behind its own Hyperdrive config (`HYPERDRIVE_ENTERPRISE`). For the retailer that pays for it or must comply. Row-level security stays on inside it too, as a second lock.
- **Not chosen: schema per company.** It costs nearly as much operational effort as a database per company (per-company migrations, per-company grants) without the clean backup, restore and compliance story, and its isolation still depends on grants being right.
- In production, a real enterprise customer would get its own Neon **project** (own compute and region), not just a database on our branch; the router code is the same, only the Hyperdrive config changes.

## One tenant context per request

`index.ts`, once per `/mcp` request:

1. `requireMcpAuth` verifies the token (signature, issuer, audience `/mcp`, expiry, `inventory` scope).
2. `resolveIdentity` takes the user from `sub` and the company from the signed `org_id` claim (chosen at sign-in), then reads the **current membership and role from D1**: a removed member gets 403 on the next call, a demoted admin loses admin tools on the next call.
3. `resolveTenant` adds the tier and database: from KV (`org:<orgId>:tenant`, 60 s) or the shared database's `tenants` table, read under RLS.
4. The resulting `{ orgId, userId, role, tier, dbBinding, requestId }` goes to the per-request server; `dbFor(ctx)` picks the database. No tool knows its tier, and no tool takes a company or user ID as input (a test checks every tool's schema).

## Where the server touches company data, and how each gets the company

| Place | Company from |
| --- | --- |
| Every Neon query (products, stock, purchase orders, settings) | `dbFor(ctx).forTenant(ctx.orgId, ...)`: right database, `set_config('app.tenant_id', orgId, true)`, RLS forced |
| `tenants` (router map) | Read under RLS for the caller's company only; written only by the owner script `tenant:set-tier` |
| KV cache | `tenantKey(ctx, "settings")`, `tenantKey(ctx, "tenant")`: every key starts with `org:<orgId>:` |
| D1 (members, invitations) | `WHERE "organizationId" = ctx.orgId`; admin tools check `ctx.role` read this request |
| Logs | Only the company ID and Postgres error codes, never row values |
| Resources | Only the four widget pages and the skills; the company playbook skill is read per company and listed as `cacheScope: private` |
| Counters | `tenantObjectName(ctx)` for the `UserState` Durable Object (rate counters). This capstone has no queues, Workflows, tasks or events |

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

`test/worker/tenancy.test.ts` (and `test/db/rls.test.ts`, which checks the policies directly as the connector role):

- Two companies hold the same SKUs and the same PO-1001; each sees only its own, and a PO created in A is "not found" in B, exactly as for a PO that never existed.
- B cannot submit, receive or cancel A's order; A's order is unchanged afterwards.
- A sale in A does not move B's stock numbers.
- `orgId`, `org_id` and `tenant` smuggled into tool arguments are ignored.
- Rows A wrote carry A's `org_id` and B has none of them; a query with no company set sees nothing.
- The audit log and the company playbook are per company; the playbook is private to its company in `skills/list` and in `resources/read`.
- An enterprise-tier company reads and writes its own database; the shared database never sees its rows.

## Inventory-specific tenancy rules

- Every table has `org_id` in its primary key, and every foreign key includes it, so a purchase order line can never point at another company's product.
- PO numbers (PO-1001...) are per company, handed out under `pg_advisory_xact_lock(hashtext('po:' || org))`, so two companies never share a counter and two requests never get the same number.
- `stock_movements` and `audit_log` are append-only for the connector role: the database itself refuses UPDATE and DELETE.
- Rate counters live in a Durable Object named from the verified company and user (`org:<orgId>:user:<userId>`), never from tool input.

## Known limits

- Shared and enterprise databases are the same Neon project in this bootcamp; a real enterprise customer would get its own project.
- Tier changes are made by an owner script, not by a tool; moving a company's existing rows between databases is manual.
