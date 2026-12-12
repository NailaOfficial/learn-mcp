# Step 20: resource commands (Naila ke liye)

Step 20 ka naya Worker `learn-mcp-step-20` hai. Ye step 19 jaisa poora naya set maangta hai, aur ek naya Durable Object class (`CompanyUsage`) aur Stripe ke 2 secrets. Koi naya Neon table bhi hai (migration 0017). Mere bina yes ke kuch create nahi hoga. D1 limit (10) ka dhyan rakho: `docs/costs-and-cleanup.md`.

Har command PowerShell mein, folder `step-20-billing-and-distribution` ke andar. Pehle Fetch aur Pull origin, phir `Copy-Item ..\step-19-generative-ui-dashboard\package-lock.json .` aur `npm ci` (PowerShell mein chalayein).

## 1. Naya set (step 19 jaise, naam 20)
D1 `learn-mcp-auth-20` (+ migrations), KV `learn-mcp-step-20-cache`, Neon branch `step-20` (parent `step-19`), `.dev.vars`, `npm run db:migrate` (ye 0017 apply karega), `npm run db:connector`, 4 queues (`learn-mcp-step-20-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`), `npm run deploy`, dono purane secrets, accounts aur seed (PowerShell mein chalayein). Ids mujhe bhejo, main `wrangler.jsonc` mein likhunga.

## 2. Stripe (sirf TEST mode)
1. dashboard.stripe.com par "Test mode" ON karo. Naya account banana ho to bootcamp ke liye alag banao, apna asli business account nahi.
2. Developers, API keys: **Secret key** (`sk_test_...`). Ye chat mein mat bhejo.
3. `.dev.vars` mein `STRIPE_SECRET_KEY=sk_test_...` likho, phir `npm run stripe:setup` (PowerShell mein chalayein). Ye Team aur Business ke 2 prices banata hai (dobara chalane se kuch double nahi banta).
4. Production secret: `npx wrangler secret put STRIPE_SECRET_KEY` (PowerShell mein chalayein) aur key paste karo.
5. Stripe mein Developers, Webhooks, Add endpoint: URL `https://learn-mcp-step-20.naila-mcp.workers.dev/stripe/webhook`, events: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`.
6. Endpoint ka signing secret (`whsec_...`) copy karo: `npx wrangler secret put STRIPE_WEBHOOK_SECRET` (PowerShell mein chalayein). Ye bhi chat mein mat bhejo.

## 3. Testing
1. `npm run smoke -- https://learn-mcp-step-20.naila-mcp.workers.dev` (PowerShell mein chalayein).
2. Claude mein: "Show my plan" (Free dikhna chahiye). Phir ek limit hit karna asaan nahi (150 calls), isliye pehle `get_my_plan`, phir admin se "upgrade to team" bolo, Stripe page par test card `4242 4242 4242 4242` (koi bhi future date, koi CVC) se pay karo.
3. Thodi der baad "Show my plan": Team dikhna chahiye. Report chalao (Team par ab chalti hai).
4. Stripe dashboard mein Webhooks, Recent deliveries mein 200 dikhna chahiye.
5. ChatGPT mein wohi get_my_plan. (ChatGPT listing ke liye alag deployment, `SHOW_UPGRADE=false`: `DISTRIBUTION.md`.)
6. Screenshots `claude.png`, `chatgpt.png` (do alag intents ka dashboard bhi step 19 ka hai; yahan plan widget aur upgrade page). Reflection aur tag tumhara.
