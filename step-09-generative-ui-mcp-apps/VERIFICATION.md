# Step 09 verification

Live MCP URL: https://learn-mcp-step-09.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-04)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 161 passed (11 files). New: `test/worker/widgets.test.ts` (which tools point at which widget, descriptions mention the widget, the three resources are listed and served with `text/html;profile=mcp-app`, no outside scripts or links, same file for every company, `open_order_form` pre-fill and limits, opening the form writes nothing, the `create_order` call the form makes records the order for the caller's company only, pagination with the cursor, text fallback), `test/db/form-options.test.ts` (a company is never offered another company's customer or product). The cross-tenant resource test now allows exactly the three widget files.
- Widgets in headless Chrome with a fake host: table (with Load more, which calls `list_orders` with the cursor), chart, form (create and error message), light and dark, no console errors.

## Live (Naila's PC)

To be filled in after the deploy and the tests in Claude and ChatGPT.
