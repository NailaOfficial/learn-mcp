# Step 21: resource commands (Naila ke liye)

Step 21 Stockroom Inventory hai, ek naya product. Naya Worker `learn-mcp-step-21`, naya D1, naya KV, aur Neon ka naya **branch ya project** chahiye (capstone purane data se alag rehta hai). Is step mein Queues, Workflows, Stripe ya embeddings nahi hain, to un ke koi resources nahi banenge. Sirf ek Durable Object class (`UserState`) hai, jo Worker ke saath khud ban jati hai. Mere bina yes ke kuch create nahi hoga. D1 limit (10) ka dhyan rakho: `docs/costs-and-cleanup.md`.

Har command PowerShell mein, folder `step-21-capstone-mcp-app` ke andar. Pehle GitHub Desktop mein Fetch aur Pull origin, phir `npm install` (PowerShell mein chalayein).

## 1. Naya set
1. D1: `npx wrangler d1 create learn-mcp-auth-21` (PowerShell mein chalayein). Jo `database_id` aaye woh mujhe bhejo.
2. KV: `npx wrangler kv namespace create learn-mcp-step-21-cache` (PowerShell mein chalayein). `id` mujhe bhejo.
3. Neon: nayi branch (ya naya project) `step-21`, role `mcp_connector` (migration 0001 banata hai). Connection string chat mein mat bhejo, sirf `.dev.vars` mein rakho.
4. `.dev.vars.example` ko copy karke `.dev.vars` banao aur naya `BETTER_AUTH_SECRET` aur `REQUEST_STATE_SECRET` generate karo (`node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))"`, PowerShell mein chalayein).
5. `npm run db:migrate` (migrations 0001 se 0004, PowerShell mein chalayein), phir `npm run db:connector` (Hyperdrive config banata hai, PowerShell mein chalayein).
6. Hyperdrive ids aur D1 aur KV ids mujhe bhejo; main `wrangler.jsonc` ke `TODO-...` bhar dunga.
7. Secrets: `npx wrangler secret put BETTER_AUTH_SECRET` aur `npx wrangler secret put REQUEST_STATE_SECRET` (PowerShell mein chalayein, values wohi jo `.dev.vars` mein hain).
8. `npm run deploy` (PowerShell mein chalayein), phir D1 migrations: `npx wrangler d1 migrations apply learn-mcp-auth-21 --remote` (PowerShell mein chalayein).
9. `npm run db:seed` (PowerShell mein chalayein): do sample companies, 20 products, 5 suppliers, PO-1001.

## 2. Staging (optional, jab tum chaho)
`wrangler.jsonc` ke `staging` mein alag D1, KV aur Neon branch lagte hain. CI sirf tab chalegi jab tum ye bana lo. Abhi zaruri nahi.

## 3. Testing
1. `npm run smoke -- https://learn-mcp-step-21.naila-mcp.workers.dev` (PowerShell mein chalayein).
2. `TEST-PLAN.md` ki 14 rows Claude aur ChatGPT dono mein. Result us file ya NOTES.md mein likho.
3. Screenshots `claude.png`, `chatgpt.png`: kam az kam 3 alag screens (stock, reorder, PO card ya dashboard). Naam, tabs, URL bar dikhne do, baqi unrelated cheezein blur.
4. `CLIENT.md`: asli chhote business ya classmate ke saath 30 minute interview, demo aur 5 acceptance tests tumhare haath se.
5. Defence video aur demo video (3 minute tak) tumhare apne naam se. Reflection aur `step-21-done` tag tumhara.
