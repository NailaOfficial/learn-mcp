# Step 19 notes: Intent-driven sales dashboard

**Live MCP URL:** https://learn-mcp-step-19.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md); this URL works once the step is deployed)

## What was built

- One new tool, `show_dashboard`. The model reads the user's question and chooses 1 to 4 **panels** from a fixed list: `kpis`, `monthly_trend`, `top_products`, `top_customers`, `recent_orders`, `forecast`. The tool description maps common intents to panels ("who should I call?" -> `top_customers` + `recent_orders`).
- The model never writes HTML or SQL. The server fills each panel with fixed, tenant-scoped queries (`src/dashboard.ts`), and the widget (`widgets/dashboard/`) only draws what it is given. This is the "approved parts" pattern: the interface changes with the question, the data access does not.
- `forecast` is a straight-line fit of the last six months, three months ahead, shown dashed and labelled as an estimate. With fewer than three months of data it says so instead of guessing.
- The widget library (`widgets/shared/parts.tsx`) is shared: the older sales chart now uses the same `BarList`.
- The `monthly-sales-review` skill now calls `show_dashboard` once for the month.
- `evals/prompts.json` has 20 new dashboard prompts (e31 to e50), 50 in total. The tool snapshot was regenerated.

## Decisions to write here (yours)

1. Which two intents did you try, and did the model pick different panels for them? Compare with a fixed dashboard: what did the generative one do better, and where would a fixed screen be safer?
2. Is a straight-line forecast honest enough for a client? What would you change before showing it to Stockroom's customers?
3. Which panel would you add next, and what fixed query would it need?

## Known limits

- Nothing here has run in Claude or ChatGPT yet. Whether the model picks sensible panels depends on the client and is only measured by the eval prompts once you run them (they cost API credit, so they wait for your yes).
- The widget layout has been built and type-checked, not looked at on a phone or in dark mode in each client.
- The forecast is a teaching model, not a statistical one.

## Reflection

(To be written by Naila in her own words: what she learned, what was hard and how she got past it, what she will learn next on her own.)
