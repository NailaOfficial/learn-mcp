# Step 20 notes: Billing and distribution

**Live MCP URL:** https://learn-mcp-step-20.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md))

## What was built

- **Plans** in Neon (`plans`, migration 0017): Free (150 units a month, no reports or imports), Team ($19, 3,000 units), Business ($79, 30,000 units). A company's plan is in `company_billing`; no row means Free.
- **Usage** is counted in one Durable Object per company (`org:<orgId>`, `src/usage.ts`). Every tool call uses 1 unit, checked at the start of the call in `src/server.ts` (so a new tool is metered without anyone remembering to). A report uses 25 units for each month it covers, an import 1 unit per 10 lines. `get_my_plan`, `upgrade_plan` and `list_my_companies` are free so a company over its limit can still see why.
- **Payment** is on Stripe's own page. `upgrade_plan` (admins only) records the Checkout session against the company, then returns a URL-mode elicitation (or a plain link for clients without it). The plan changes only when Stripe's signed webhook (`POST /stripe/webhook`) arrives.
- **The webhook** checks the signature on the raw body, finds the company through one narrow SQL function (`billing_company_for_ref`), sets the tenant with the same helper as every other write, stores the event ID (a repeat changes nothing) and ignores an event older than the one already applied.
- **Background work** (reports, imports) needs a paid plan, checked again by the queue consumer and the Workflow before each consequential step, so a cancellation stops queued work.
- **`SHOW_UPGRADE=false`** (a ChatGPT listing): the limits stay, but there is no `upgrade_plan`, no prices and no link. See `DISTRIBUTION.md`.
- A year-long report on Team would use 10% of the month, so the server asks the user first and says how much it will use.

## Decisions

1. Filhal Free plan ki 150 units aur reports ki pabandi rakhungi. Is se customer basic features try kar sakta hai aur hamara kharcha bhi mehdood rehta hai. Asli usage aur cost dekh kar baad mein limit badal sakti hoon; abhi ise profitable hone ki guarantee nahi samajhti.

2. Har blocked call par naya Stripe Checkout session nahi banna chahiye. Server wajah bataye aur upgrade ka option de; link tab bane jab admin khud upgrade_plan use kare. Is se bekar sessions nahi banengi.

3. SHOW_UPGRADE=false ho to customer hamari website ke account ya billing page se upgrade kar sake. Wahan authenticated admin apni company ke liye checkout shuru kare. Yeh rasta abhi bana nahi hai to use proposed next step likhein, completed feature nahi.

## Known limits

- A real Stripe test-mode purchase (sandbox), a real signature and the redirect page were run live in claude.ai (see `VERIFICATION.md`). ChatGPT was only checked on the Free plan; Business, cancellation and failed payments were not tried live.
- Decision 2 above is not built: the code still creates a Checkout link for an admin whose call hits the limit (`src/server.ts`). Decision 3 (a billing page on a website) is not built either; both are proposed next steps, not features of this step.
- Failing closed: if Neon can't be reached for the plan check, tools refuse rather than work for free.
- Units are not refunded if a report fails to start after they were used.
- The share-of-plan confirmation is in the ordinary report tool; the Tasks path keeps its own "large report" question.

## Reflection

1. Is step mein samajh aaya ke plan ki pabandi server lagata hai, sirf chat ka jawab nahi. Payment Stripe ke page par hoti hai aur hamare flow mein verified webhook milne par company ka plan update hua.

2. Webhook setup aur secrets lagane ke qadam samajhne mein waqt laga. Claude ki rehnumai mein setup kiya aur Free par report refuse hone se lekar test checkout, Team upgrade aur report publish hone tak poora flow khud test kiya.

3. Main Stripe ki docs mein subscription cancellation aur failed payments ke bare mein khud parhna chahti hoon, taake samajh sakoon ke in suratoun mein company ka access aur plan kaise update karna chahiye.
