# Step 17: resource commands (Naila ke liye, ek ek karke)

Code tayyar hai. Har command PowerShell mein, folder `step-17-testing-and-observability` ke andar. Koi naya resource sirf tumhari haan ke baad; kisi purane step ka kuch delete nahi hota.

Pehle GitHub Desktop mein **Fetch origin** aur **Pull origin**.

1. `cd step-17-testing-and-observability` (PowerShell mein chalayein), `Copy-Item ..\step-16-security-hardening\package-lock.json .` (PowerShell mein chalayein), `npm ci` (PowerShell mein chalayein).
2. Local checks, bina kisi resource ke: `npm run check:architecture` (PowerShell mein chalayein, "passed" aana chahiye), `npm run check:architecture:selftest` (PowerShell mein chalayein; Windows par `bash` chahiye, Git Bash ke saath aata hai. Agar na chale to Claude ko batao), `npm test` (PowerShell mein chalayein).
3. Naye resources (step 16 jaise): D1 `learn-mcp-auth-17`, KV `learn-mcp-step-17-cache`, Neon branch `step-17` (parent `step-16`), `.dev.vars` (DATABASE_URL, BETTER_AUTH_SECRET, REQUEST_STATE_SECRET), `npm run db:migrate`, `npm run db:connector` (2 Hyperdrive), 4 queues `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`. Har command ke saath mujhe ids bhejo, main `wrangler.jsonc` mein likhunga.
4. Deploy: `npm run deploy` (PowerShell mein chalayein). Phir dono secrets: `BETTER_AUTH_SECRET` aur `REQUEST_STATE_SECRET` (step 16 ki command jaisi, PowerShell mein chalayein).
5. Accounts aur data (step 16 jaisa seed aur embed), connector `Stockroom Step 17`.
6. Evals (sirf tumhari haan ke baad, thoda kharch hota hai): `.dev.vars` mein `ANTHROPIC_API_KEY=` likho, phir `npm run evals` (PowerShell mein chalayein). `evals/results.md` padho.
7. Cloudflare dashboard: Worker `learn-mcp-step-17` mein Observability: Logs (tool_call lines) aur Traces (`tool ...` span ke neeche `db.transaction`) ke screenshots.
8. Claude aur ChatGPT mein kuch tool calls, screenshots `claude.png` aur `chatgpt.png`. Reflection apni zubaan mein.
