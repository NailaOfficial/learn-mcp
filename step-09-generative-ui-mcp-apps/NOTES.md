# Step 09 notes: Generative UI with MCP Apps (React widgets)

**Live MCP URL:** https://learn-mcp-step-09.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md) for the deploy and the tests in claude.ai and ChatGPT)

The step 08 server, now able to answer with small interactive screens (widgets) inside the chat: an orders table, a sales chart and a new order form. The model decides which one to show by choosing the tool; the server still supplies the data and re-checks the company on every call.

## What changed from step 08

- `widgets/`: three React apps, one folder each (`orders`, `sales`, `order-form`) plus `shared/` (host connection hook, styles, number formatting).
- `scripts/build-widgets.ts` (`npm run build:widgets`): builds each widget into ONE self-contained HTML file in `dist/widgets/<name>/index.html` (Vite with `vite-plugin-singlefile`). The host shows a widget in a sandboxed iframe that blocks outside scripts, so everything is inlined. `dev`, `deploy`, `test` and `typecheck` run it first (npm `pre` scripts).
- `src/widgets.ts`: registers the three files as `ui://stockroom/...` resources with the MCP Apps type `text/html;profile=mcp-app`.
- `src/server.ts`: `list_orders` and `get_sales_summary` now use `registerAppTool` with `_meta.ui.resourceUri`; new tool `open_order_form`. Their descriptions say there is a widget, so the model picks the right one. Every tool still returns a text summary and structured data, so hosts without widgets still work.
- `src/orders.ts`: `listFormOptions` (this company's customers and products for the form).
- Tests: `test/worker/widgets.test.ts`, `test/db/form-options.test.ts`; the tool list and the resource list in the older tests updated. 161 tests.
- Own Worker `learn-mcp-step-09`, own auth D1 `learn-mcp-auth-09`, own KV `CACHE`, Neon branch `step-09` from `step-08`.

## Commands (PowerShell, in this folder)

```powershell
npm install
npm run build:widgets    # the three HTML files in dist/widgets
npm test                 # builds the widgets first, then 161 tests
npm run deploy           # builds the widgets first
```

## Design notes

- **Standard APIs only.** The widgets use `@modelcontextprotocol/ext-apps` (`useApp`, `ontoolinput`, `ontoolresult`, `callServerTool`) and nothing ChatGPT-only (no `window.openai`), so the same file runs in Claude and ChatGPT.
- **Where the data comes from.** The widget receives the tool's `structuredContent` (the same data the model got). It never has its own database access or token. "Load more" and "Create order" are `callServerTool` calls that go back through the host to `/mcp`, so the server checks the signed-in company on each one, exactly as for a model call. The widget file contains no company data and is identical for every company (a test reads it as two companies and compares).
- **Why `open_order_form` is a separate tool.** `create_order` writes. If it also showed the form, the model would write an order just by opening a form. So `open_order_form` is read-only and only shows the form; the writing happens when the user presses the button, through `create_order`. If the user already gave complete details the model can call `create_order` directly.
- **Text fallback.** Every tool still answers in text. `open_order_form` tells a host without widgets to ask for the details and call `create_order`.
- **Theme.** The page background is transparent and colours come from the host's CSS variables, with fallbacks; dark and light were checked.
- **Size.** Each widget file is about 450 KB (about 130 KB gzipped), most of it React and the MCP Apps client. This is the widget file, read once as a resource. It is not the tool result, which stays small (the orders page is 20 rows by default, 50 at most).
- **Checked without a host.** Besides the server tests, the three built files were opened in headless Chrome inside a small fake host that speaks the MCP Apps messages: table, load more, chart, form create and form error all worked in light and dark with no console errors.

## Defence notes

Not a defence step. Things to be able to explain: why the widget has to be one file; how the model chooses between a widget and plain text; why the form's button calls `create_order` and not the model; why a widget cannot read another company's data.

## Reflection

- **What I learned:** Is step mein samajh aaya ke MCP App se chat ke andar orders ki table, sales ka chart aur order banane ka form dikhaya ja sakta hai. Maine Claude aur ChatGPT mein ye screens khud test ki.
- **What was hard and how I got past it:** ChatGPT ke order form mein ghalti se quantity product wale box mein likh di thi, jis par laal error aaya. Phir product aur quantity sahi jagah bhar kar dobara try kiya to order ban gaya.
- **What I will learn next on my own:** Main form validation khud seekhna chahti hoon, taake ghalat entry par user ko saaf message mile aur database mein koi ghalat order save na ho.
