# Step 20 notes: Billing and distribution

**Live MCP URL:** https://learn-mcp-step-20.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md); this URL works once the step is deployed)

## What was built

- **Plans** in Neon (`plans`, migration 0017): Free (150 units a month, no reports or imports), Team ($19, 3,000 units), Business ($79, 30,000 units). A company's plan is in `company_billing`; no row means Free.
- **Usage** is counted in one Durable Object per company (`org:<orgId>`, `src/usage.ts`). Every tool call uses 1 unit, checked at the start of the call in `src/server.ts` (so a new tool is metered without anyone remembering to). A report uses 25 units for each month it covers, an import 1 unit per 10 lines. `get_my_plan`, `upgrade_plan` and `list_my_companies` are free so a company over its limit can still see why.
- **Payment** is on Stripe's own page. `upgrade_plan` (admins only) records the Checkout session against the company, then returns a URL-mode elicitation (or a plain link for clients without it). The plan changes only when Stripe's signed webhook (`POST /stripe/webhook`) arrives.
- **The webhook** checks the signature on the raw body, finds the company through one narrow SQL function (`billing_company_for_ref`), sets the tenant with the same helper as every other write, stores the event ID (a repeat changes nothing) and ignores an event older than the one already applied.
- **Background work** (reports, imports) needs a paid plan, checked again by the queue consumer and the Workflow before each consequential step, so a cancellation stops queued work.
- **`SHOW_UPGRADE=false`** (a ChatGPT listing): the limits stay, but there is no `upgrade_plan`, no prices and no link. See `DISTRIBUTION.md`.
- A year-long report on Team would use 10% of the month, so the server asks the user first and says how much it will use.

## Decisions to write here (yours)

1. Do you keep Free at 150 units and no reports? What would Stockroom's costs per call be (Neon, Workers, Workers AI), and what limits cover them with a margin?
2. At the limit, an admin's blocked call creates a Stripe Checkout session each time. Is that acceptable, or would you create the link only through `upgrade_plan`?
3. Which deployment is the ChatGPT listing, and how will paying customers reach the payment page without the ChatGPT listing showing it?

## Known limits

- Nothing here has touched Stripe yet. The tests stub Stripe's API and sign their own webhooks; a real test-mode purchase, a real signature and the redirect pages are unproven until you run them (`docs/step-20-resources.md`).
- Failing closed: if Neon can't be reached for the plan check, tools refuse rather than work for free.
- Units are not refunded if a report fails to start after they were used.
- The share-of-plan confirmation is in the ordinary report tool; the Tasks path keeps its own "large report" question.

## Reflection

(To be written by Naila in her own words: what she learned, what was hard and how she got past it, what she will learn next on her own.)
