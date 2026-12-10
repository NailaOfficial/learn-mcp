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

Jawab 1: “Who should I call this week?” par customers aur recent orders ke panels aaye, jabke aglay teen mahine ke sawal par trend aur forecast aaya. Samajh aaya ke sawal ke mutabiq panels chunna faidemand hai, lekin order approve karne jaise kaam ke liye fixed screen zyada mehfooz hogi.

Jawab 2: Seedhi lakeer wala forecast sirf shuruati andaza hai, pakki prediction nahi. Main “estimate” ke saath iski limitations bhi saaf dikhana chahungi, kyunke yeh season aur achanak badalne wali sales ko nahi samajhta.

Jawab 3: Agla panel main un customers ka jorna chahungi jinhon ne kaafi arse se order nahi diya. Iske liye apni company ke customers ki last order date nikalne wali fixed query ka tareeqa khud seekhungi.

## Known limits

- Tested live in claude.ai and ChatGPT with two questions each (see VERIFICATION.md). Only the enterprise company was connected. The 20 eval prompts have not been run (they cost API credit, so they wait for your yes). Claude Desktop, a phone and dark mode were not tested.
- The widget layout has been built and type-checked, not looked at on a phone or in dark mode in each client.
- The forecast is a teaching model, not a statistical one.

## Reflection

Testing mein pehle dashboard ke bajaye purane tools se jawab aa raha tha. Claude ke saath tool descriptions clear karwa kar dobara test kiya, to sahi dashboard aaya; is se samajh aaya ke description bhi tool select karne par asar dalti hai.
