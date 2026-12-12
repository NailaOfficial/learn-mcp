# Step 07 notes: Multi-tenant MCP servers and databases

**Live MCP URL:** https://learn-mcp-step-07.naila-mcp.workers.dev/mcp (deployed 2026-12-04, tested in claude.ai and ChatGPT, see [VERIFICATION.md](VERIFICATION.md))

The step 06 sales server made multi-tenant by design. The decision record, the comparison of isolation models and the cross-tenant results are in **[TENANCY.md](TENANCY.md)**.

## What changed from step 06

- `src/tenant.ts`: the tenant context `{ orgId, userId, role, tier, dbBinding, requestId }`, resolved once per request; `tenantKey()`, `tenantObjectName()`, `TenantEnvelope` and `envelope()` for every later step.
- `src/db.ts`: the tenant router. `dbFor(ctx)` returns the shared or the dedicated database; `lookupTier()` reads the `tenants` table.
- `db/migrations/0006_tenancy.sql`: `tenants` (router map) and `company_settings`, both with forced RLS, applied to every tenant database.
- New tools: `get_order`, `list_my_companies`, `get_company_settings`, `update_company_settings` (admin), `invite_member` (admin, returns an invitation link), `remove_member` (admin).
- `/accept-invitation` page: sign in with the invited email and join.
- Scripts: `db:migrate` creates the dedicated database if needed and migrates **every** tenant database; `db:connector` sets one connector password and creates one Hyperdrive config per database (caching off); `db:seed -- email --db enterprise`; `tenant:set-tier -- email enterprise|shared`.
- Workers KV namespace `CACHE` for per-company settings and tier, keys `org:<orgId>:...`.
- Own auth database `learn-mcp-auth-07`, Neon branch `step-07` from `step-06`.
- `compatibility_date` is 2026-11-30, not the day the step was created (2026-12-01): the newest workerd release supports dates up to 2026-11-30.

## Commands (PowerShell, in this folder)

```powershell
npm install
npm test                                                    # 129 tests
npm run db:migrate                                          # shared + enterprise databases
npm run db:connector                                        # two Hyperdrive ids to put in wrangler.jsonc
npm run deploy
npm run db:seed -- naila-step07@example.com                 # admin's company, shared database
npm run tenant:set-tier -- naila-ent07@example.com enterprise
npm run db:seed -- naila-ent07@example.com --db enterprise  # retailer's company, its own database
```

## Confirming which database each company reached

- `get_company_settings` says the tier ("shared" or "enterprise").
- Cloudflare dashboard, Hyperdrive: `learn-mcp-step-07` and `learn-mcp-step-07-enterprise` each show their own query counts.
- Neon console, branch `step-07`, Tables: database `neondb` vs `stockroom_enterprise`.

## Defence notes (step 08 video)

Questions: why a dedicated database only for the enterprise tier; why a token speaks for one company for its whole life; why invitations are a link here; how a removed member is cut off on the next call.

## Reflection

- **What I learned:** Is step mein samajh aaya ke aik hi system mein alag companies ka data alag rehna chahiye. Maine Primary aur Enterprise accounts se settings aur data check kiya, aur doosri company ka data mangne par access nahi mila.
- **What was hard and how I got past it:** ChatGPT purani sign-in cookie ki wajah se pehle wale account se connect ho raha tha. Claude ki rehnumai mein us site ki cookie saaf ki aur "Connect another account" se doosra account jor kar dobara test kiya.
- **What I will learn next on my own:** Main row-level security khud parhna chahti hoon, taake samajh sakoon ke database har company ko sirf uska apna data kaise dikhata hai.
