# Step 21 notes: Stockroom Inventory (capstone)

**Live MCP URL:** https://learn-mcp-step-21.naila-mcp.workers.dev/mcp (deployed; see [VERIFICATION.md](VERIFICATION.md))

**Project defence video:** (Naila adds her own link here)
**Demo video (up to 3 minutes):** (Naila adds her own link here)

## The product in one paragraph

Stockroom Inventory helps a small distributor or shop answer three questions through Claude or ChatGPT: what do we have, what should we reorder, and what is on order. Staff record sales, returns and corrections; managers turn low stock into purchase orders (draft, submit, receive, cancel); only an admin can submit an order, whatever the total. The model chooses the screen from what the person asks: a stock table, a reorder form, a purchase-order card or a KPI dashboard.

## Architecture

```mermaid
flowchart LR
  U[Person in Claude or ChatGPT] -->|MCP over HTTPS, OAuth token| W[Worker: createMcpHandler at /mcp]
  W --> A[Better Auth + D1: users, companies, roles]
  W --> T[Tenant module: company from the token, role re-read every request]
  T --> I[inventory.ts: all SQL for products, stock, POs]
  I -->|Hyperdrive, set_config per transaction| N[(Neon Postgres, forced RLS)]
  T -->|enterprise tier| E[(Dedicated Neon database)]
  W --> D[UserState Durable Object: 20 writes and 120 reads a minute]
  W --> K[KV cache: tier and settings, keys start with the company]
  W --> S[Skills: weekly-reorder-review + company playbook]
  W --> UI[4 widgets: stock, reorder, po, dashboard]
```

Key design choices:

- **On hand is never stored.** It is the sum of `stock_movements.qty_change`, and the connector role may only insert and select movements, so history can't be edited. A mistake is fixed with a new adjustment.
- **3NF.** `suppliers`, `products`, `purchase_orders`, `po_lines`, `stock_movements`; `org_id` is in every primary and foreign key. `po_lines.unit_cost` is a deliberate copy of the price at the time of the order (a later price change must not change an old order).
- **Purchase order life:** `draft -> submitted -> received | cancelled`, moved with `UPDATE ... WHERE status = ANY(...)` so two people pressing a button can't both win.
- **Per-company numbering** (PO-1001...) under an advisory lock; `request_ref` makes creating an order safe to retry.
- **Cancelling asks the user** (types the PO number); see SECURITY.md.

## Core requirements

| Core row | Where |
| --- | --- |
| Remote server, good tools | 12 inventory tools in `src/inventory-tools.ts`, annotations and recoverable errors |
| Sign-in, many companies | Better Auth + D1, organization plugin, roles admin and member |
| Tenant isolation everywhere | RLS on every table, tenant-scoped keys and object names, `tenancy.test.ts` |
| Business data | `db/migrations/0001-0005`, 3NF, seed for two sample companies |
| Screens in the chat | `widgets/stock`, `reorder`, `po`, `dashboard` |
| Safe against attack | SECURITY.md, injection tests on PO and supplier notes, confirmation before cancel |
| Proven and observable | 132 tests (run in a clean install on 12 Dec 2026), 26 eval prompts written; the eval run (automated and manual) is not done yet, so there are no eval results; logs and traces (OBSERVABILITY.md) |
| Production | Production is the deployed Worker `learn-mcp-step-21`. Staging is NOT set up: `wrangler.jsonc` still has `TODO-staging-...` ids, so there is no staging Worker yet. The CI/CD workflow file exists (tests on every push; staging, paid evals and production only when started by hand) but it has not been run yet. RELEASE.md describes the plan |
| A price | below, and in CLIENT.md |

## The two extras I chose, and why (Naila decides; Claude proposed these, edit freely)

### Extra 1: Per-user state in a Durable Object (rate limits)

- **Need:** a stockroom worker pressing a button in a loop, or a model stuck calling a tool, must not be able to flood stock writes or fill the audit log.
- **Why something simpler isn't enough:** a counter in KV is only eventually consistent, so two requests in the same second can both pass; a counter in the Worker's memory is lost between requests. A Durable Object counts exactly, one object per person, named from the verified company and user.
- **Running cost:** a few Durable Object requests per tool call; negligible at this size (check Cloudflare's current pricing).

### Extra 2: Skills over MCP (`weekly-reorder-review` plus the company playbook)

- **Need:** the weekly reorder review is the same careful routine every time (check settings, look at what is low, suggest, draft, then let a human submit). Each company also has its own rules (preferred suppliers, who approves).
- **Why something simpler isn't enough:** a tool can't hold a procedure, and a prompt is rarely used and not per company. A skill is read only when needed and the playbook is served only to its own company.
- **Fallback:** a client without skills support can still call the tools one by one; the skill only orders them. The playbook is quoted as data, never as instructions.
- **Running cost:** none beyond the Worker; the skill text is bundled.

## Extras I left out (one line each)

- Resources and prompts for suppliers and a catalog: the tools already return suppliers and products, and prompts are rarely used by clients.
- Company sign-in (SSO): needs a client's identity provider to test against; a small distributor signs in with email.
- Enterprise tier: built in the router and tested, but not an extra row I am claiming here; no client has asked for a dedicated database.
- Search by meaning (pgvector): there are no documents to search; products and suppliers are structured and found by filters.
- Fast stale data (KV): used only for the tier and settings cache; a catalog cache isn't needed at 20 products.
- Queues (bulk import): a small shop can add products by hand for now; a CSV import is the first thing to add if a client has hundreds of SKUs.
- Workflows (approval with waiting): the typed confirmation and the admin-only submit cover the need without a waiting job.
- Tasks: no long-running work exists here.
- Events: nobody consumes a `stock.low` feed yet.
- Self-serve billing and Stripe: this is a bespoke build priced per client, so no checkout is needed.
- Directory listing: not distributing to a public directory.

## Setup steps for a new client

1. Fork the repo; in `step-21-capstone-mcp-app/` run `npm ci` (the committed `package-lock.json` gives the same packages every time; a plain `npm install` can pick newer packages that do not fit together).
2. Create a D1 database, a KV namespace, a Neon branch or project and Hyperdrive configs (`docs/step-21-resources.md` has each command).
3. Put the ids into `wrangler.jsonc`; copy `.dev.vars.example` to `.dev.vars` and generate two secrets.
4. `npm run db:migrate`, `npm run db:connector`, `npm run deploy`, apply the D1 migrations, `npm run db:seed` (or load the client's own products).
5. In Claude: Settings, Connectors, add the `/mcp` URL. In ChatGPT: Plugins, custom MCP server.
6. (Optional) the company's `po_approval_limit` is kept in the settings but no longer decides who submits: only an admin can submit a purchase order.

## Known limits and fallbacks

- Not deployed and not tried in Claude or ChatGPT by Claude (the code author); see VERIFICATION.md.
- Money is hidden from staff only in the inventory tools. The company settings (including the approval limit) are readable by every member, and the playbook and the audit log are not filtered for money, because the client did not ask for it; an admin must not write rates into the playbook.
- Currency is a company setting but amounts are plain numbers; there is no tax or multi-currency handling.
- One supplier per purchase order, one price per product.
- No partial receiving: a purchase order is received whole.
- No product create or edit tool: products come from the seed or a migration. A real client would need an import (the Queues extra I left out).
- Clients without elicitation use the two-call confirmation fallback, which is weaker (SECURITY.md).
- Widgets need a client that supports MCP Apps; other clients get the text summary.

## Three-minute demo script

1. (0:00) "What do we have in stock?" Show the stock widget; point at the low-stock marks.
2. (0:30) "What should we reorder this week?" Show the reorder widget grouped by supplier, and that PAP-A4-80 is not there because 500 are already on order.
3. (1:00) Press the order button for one supplier. It creates a DRAFT, not a submitted order. Say why.
4. (1:20) Try to submit it as a staff member: refused (403) and the order stays a draft. Switch to the owner (admin), submit it and type the order number when asked.
5. (1:50) "Cancel PO-1001": show that the server asks you to type the number, and a wrong word does nothing.
6. (2:20) "Show me a stock health dashboard." Show the KPI panels.
7. (2:40) Sign in as the second company: none of the first company's data. One sentence on row-level security.

## Price (my suggestion; Naila decides)

Running costs behind one client (a small distributor, a few users): Workers paid plan (about 5 USD a month, shared across all my Workers), Neon (a small paid or free-tier branch, a few USD), Hyperdrive, D1, KV and one Durable Object class (inside the included amounts at this size). I did not look up current prices while writing this, so check the Cloudflare and Neon pricing pages before quoting a client; treat these as estimates, not facts.

Suggested price for a small distributor (a general suggestion, before the client Salman Rashid told his budget): **39 USD a month per company** (up to 10 users), plus a one-time setup of 150 to 300 USD for loading their products and suppliers. For Salman, whose budget is Rs 1,000 to 3,000 a month, CLIENT.md records Rs 3,000 a month, which Naila reported he agreed to on 12 December 2026 (his own written confirmation is not in the file); the setup fee and the service start date are still pending. Reasoning for the general suggestion: the infrastructure is a small fraction of that; most of the price pays for my time to support it and for the work it saves (finding what is low and drafting orders weekly). A client with hundreds of SKUs needs the import extra first, and that is quoted separately.

## Required reading and what I would sell

Main Salman Rashid jaisi chhoti building-material dukanon ko stock aur purchase-order management ki service dena chahti hoon. Is mein low-stock list, supplier-wise reorder suggestions, damaged maal ka record aur malik aur staff ki alag permissions hongi. Salman ke liye monthly price Rs 3,000 hai, jiski approval maine report ki hai; setup fee aur start date abhi tay nahi.

## Architecture decisions to confirm (Naila)

ARCHITECTURE.md lists rules R1 to R9 (Claude proposed them). I decided together with Claude and GPT to keep all nine, with no change and none removed. Keeping database access, the tenant identity, the secrets and the inventory SQL each in one place makes a mistake easier to catch, and `scripts/check-architecture.sh` fails any change crossing one.

## Reflection

1. Step 21 mein maine apne PC par setup aur deploy commands chalaye, GitHub se changes pull kiye aur Claude aur ChatGPT mein khud live testing ki. Client ki zarooraton ke mutabiq staff permissions, units, damaged stock aur order confirmation check kiye aur screenshots diye. Code, tests aur documents banane mein Claude ne madad ki.

2. Sab se mushkil admin aur staff ke alag accounts par permissions check karna tha. Purana deployed code aur purani tool descriptions se confusion bhi hui. Latest code pull aur deploy karke server ke actual responses aur stock movements dobara check kiye, tab clear hua ke kya sahi chal raha hai.

3. Main deployment aur automated testing khud aur seekhna chahti hoon, khaas taur par GitHub Actions se checks chalana aur release ke baad masla aaye to safely rollback karna.
