# Step 06 notes: Production data tools on Neon (Hyperdrive, writes, row-level security)

**Live MCP URL:** https://learn-mcp-step-06.naila-mcp.workers.dev/mcp

> Status (2026-11-30): deployed (version 5b2f4159) through Hyperdrive (caching off) as `mcp_connector`, RLS forced, tested in claude.ai and ChatGPT: paging, summaries, and orders SO-1204 and SO-1205 created. Evidence: VERIFICATION.md and the screenshots here.

Stockroom's first paying customers are coming on: their staff page through thousands of orders and record new ones, and must never see another customer's rows, even if one of my queries has a bug. This step keeps the step 05 sales server and makes its data access production-ready.

## What changed from step 05

| | Step 05 | Step 06 |
| --- | --- | --- |
| Driver | Neon serverless driver over HTTP | `pg` (node-postgres) through **Cloudflare Hyperdrive** |
| Database role the Worker uses | the owner (`neondb_owner`) | **`mcp_connector`**: reads and writes business rows, can't change the schema, can't TRUNCATE, no BYPASSRLS |
| Company filter | `WHERE org_id = $1` in every query | the same, **plus forced row-level security** on every table that holds a company's rows |
| Writes | none | **`create_order`**, validated, in one transaction |
| New tools | | `list_orders` (filters, cursor pages), `get_sales_summary` (by month, product or customer) |
| Neon | branch `step-05` | branch `step-06` (from `step-05`) for production, `step-06-dev` (from `step-06`) for local work |
| Auth database | `learn-mcp-auth-05` | its own `learn-mcp-auth-06`, so step 05 stays untouched while it is graded |

## How a tool reaches the database

Every tool calls `db.forTenant(orgId, "read" | "write", fn)` (`src/db.ts`):

1. a new `pg` Client connects to Hyperdrive (cheap: Hyperdrive keeps the real connections to Neon warm);
2. `BEGIN` (`BEGIN READ ONLY` for the read tools);
3. `SELECT set_config('app.tenant_id', $1, true)` with the company **from the verified token**, as a parameter. The `true` makes it local to this transaction, so a pooled connection that serves the next request never carries this company (book lesson 19.9);
4. the tool's fixed queries;
5. `COMMIT`, or `ROLLBACK` on any error.

No tool reaches Postgres any other way.

## Row-level security (migration 0005)

On all ten tables with an `org_id` column (the five business tables and the staging tables):

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;          -- applies to the owner too
CREATE POLICY tenant_isolation ON orders TO mcp_connector, CURRENT_USER
  USING      (org_id = current_setting('app.tenant_id', true))   -- which rows it may see, update, delete
  WITH CHECK (org_id = current_setting('app.tenant_id', true));  -- which rows it may write
```

`current_setting('app.tenant_id', true)` is NULL when no company was set, and `org_id = NULL` is never true, so a query outside `forTenant` sees nothing and can write nothing (failing closed). The owner is in the policy only so the seed script can copy the demo data, one company at a time.

### What RLS doesn't cover, and how each gap is closed (book lesson 19.10)

| Gap | Closed by |
| --- | --- |
| A role that skips RLS | `mcp_connector` is `NOBYPASSRLS`, not a superuser; `FORCE` makes the owner obey the policies too |
| TRUNCATE ignores RLS | `TRUNCATE` revoked on every business table from everyone, owner included |
| SECURITY DEFINER functions and views run as their owner | none exist, and the connector can't create any (no CREATE on any schema); a test checks the catalog |
| Keys pointing across companies | `org_id` is in every primary and foreign key (step 05) |
| "Not found" that tells a missing row from another company's row | the lookups run under RLS, so another company's customer or product is simply not there: same message either way |
| A cache that doesn't see the company setting | Hyperdrive query caching **off** (`--caching-disabled`) |
| Rows in logs and errors | only the Postgres error code is logged, never its message or detail (a message can quote row values) |

## The data matrix and the planted bugs (book lesson 19.12)

`test/matrix.ts` acts as one company against every table, as `mcp_connector`: read with no WHERE clause, update and delete the other company's rows, insert a row for the other company. `test/worker/matrix.test.ts` does the same through every tool: company B records an order of 7,777 floor cleaners, then company A calls every tool, and no answer may contain it.

The matrix passes on the real setup and **caught each planted bug** (`test/db/rls.test.ts`):

1. **A tool query with no WHERE clause** on a table whose RLS was switched off: read leak and write leak found on `orders`. With RLS back on, the same query is harmless.
2. **A policy whose WITH CHECK lets any row in** (`WITH CHECK (true)` on `order_items`): write leak found. Note: an UPDATE would not show this bug, because Postgres also checks the read policy on the new row when an UPDATE has a WHERE clause; the probe uses an INSERT.
3. **A query outside forTenant**: it fails closed (sees nothing in every table), and the matrix flags it as a broken tool.

## The new tools

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_orders` | Newest first; filters `from`, `to`, `customer` (part of name or email), `product` (part of name); `limit` 1 to 50; `cursor` from the last page. Returns each order's number, date, customer, items and total, how many orders match in all, and `nextCursor` | read-only |
| `get_sales_summary` | Totals by `month`, `product` or `customer`, plus orders, revenue and average order value; top `limit` groups and a count of the rest | read-only |
| `create_order` | Customer (exact name or email) and 1 to 20 products (exact names) with quantities. Each line copies today's list price into `unit_price`. Next order number per company, under an advisory lock so two orders can't take the same number. All saved or nothing | not read-only, not destructive, not idempotent |

The cursor is keyset pagination: the last order's date and ID. The next page starts strictly after it, so a new order never makes a page skip or repeat a row.

## Commands (Naila's PC, PowerShell, in this folder)

```powershell
npm install
npm run typecheck
npm test                                   # 110 tests: database (PGlite, as mcp_connector) and Worker (workerd)
npm run db:migrate                         # owner connection string from .dev.vars, branch step-06
npm run db:connector                       # connector password + Hyperdrive (caching off); prints the Hyperdrive id
npm run deploy
npm run db:seed -- naila-step06@example.com  # after the first sign-in
```

Local development (optional): create `step-06-dev` from `step-06` in the Neon console, then set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` to the `mcp_connector` connection string of that branch before `npm run dev`.

Confirming requests go through Hyperdrive: Cloudflare dashboard, **Storage & Databases > Hyperdrive > learn-mcp-step-06 > Metrics** shows the queries; Neon's monitoring shows a handful of pooled connections instead of one per request.

## Defence notes (for the video at step 08)

Questions to be ready for: Why is `set_config(..., true)` local to the transaction? What would go wrong with Hyperdrive caching on? Why does the matrix probe use an INSERT for WITH CHECK? Why can't the connector TRUNCATE?

## Found while testing

claude.ai showed the model only the text of `list_orders`, not `structuredContent`, so on "next page" it couldn't see `nextCursor` and used a date filter instead. The cursor is now written into the text too (with a test), and the next live run sent it.

## Reflection

- **What I learned:** Is step mein samajh aaya ke orders ki lambi list pages mein dikhayi ja sakti hai aur cursor se agla page milta hai. Maine latest orders dekhe, agla page mangwaya aur Quetta Corner ke liye naya order bana kar test kiya.
- **What was hard and how I got past it:** "Agla page" mangne par dikkat aayi, kyunke cursor model ko nazar nahi aa raha tha. Claude ki madad se cursor text response mein bhi add karwaya, phir redeploy karke dobara test kiya.
- **What I will learn next on my own:** Main cursor pagination khud seekhna chahti hoon, taake samajh sakoon ke pages badalte waqt koi order dobara na aaye aur koi chhoot bhi na jaye.
