# Step 09 verification

Live MCP URL: https://learn-mcp-step-09.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-04)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 161 passed (11 files). New: `test/worker/widgets.test.ts` (which tools point at which widget, descriptions mention the widget, the three resources are listed and served with `text/html;profile=mcp-app`, no outside scripts or links, same file for every company, `open_order_form` pre-fill and limits, opening the form writes nothing, the `create_order` call the form makes records the order for the caller's company only, pagination with the cursor, text fallback), `test/db/form-options.test.ts` (a company is never offered another company's customer or product). The cross-tenant resource test now allows exactly the three widget files.
- Widgets in headless Chrome with a fake host: table (with Load more, which calls `list_orders` with the cursor), chart, form (create and error message), light and dark, no console errors.

## Live (Naila's PC, deployed 2026-12-05)

- Deployed as `learn-mcp-step-09` (version 0601e00a-2f4f-4a0b-b8c1-6bb82751bf97). Own Neon branch `step-09`, D1 `learn-mcp-auth-09`, KV `learn-mcp-step-09-cache`, two Hyperdrive configs (shared and enterprise).
- Company A (shared tier, Primary account) and company B (enterprise tier, own database `stockroom_enterprise`, account Enterprise) both seeded.
- Claude (`claude.png` to `claude-8.png`): `list_orders` opens the orders table widget (203 matching orders at first, Load more pages through to older orders), `get_sales_summary` opens the revenue by month chart, `open_order_form` opens an empty form, the filled form's Create order button created SO-1205 (Faisal General Store, Rs 4,800). When the user gave complete details, the model called `create_order` directly and made SO-1204 (Mehran Stationers, Rs 1,350); this is by design.
- ChatGPT (`chatgpt.png` to `chatgpt-6.png`, Primary account): the same table (205 matching orders, newest SO-1205), Load more, the chart, the form, and a created order SO-1206 (Rawal Electronics, 4 x USB-C cable 1m, Rs 1,800). `chatgpt-5.png` shows the server's recoverable error when a product name did not match, shown inside the form.
- Tenant isolation (`chatgpt-7.png`, `chatgpt-8.png`): asking for the Enterprise connected account shows 203 matching orders with SO-1203 on top. The orders made in company A (SO-1204, SO-1205, SO-1206) never appear. Company A ends with 206 orders.
- Date note: the server uses UTC for "today", so SO-1204 and SO-1205 are dated 2026-12-04 while it was already 5 Dec in Karachi.
- Screenshots in this folder are the blurred copies; originals are kept outside the repo.
