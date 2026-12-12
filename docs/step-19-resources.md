# Step 19: resource commands (Naila ke liye)

Step 19 ka naya Worker `learn-mcp-step-19` hai aur ye step 18 ke production jaisa poora naya set maangta hai (koi naya table nahi, koi naya migration nahi). Pehle faisla: step 18 ke resources par hi kaam chalana hai ya naya set banana hai. `docs/costs-and-cleanup.md` mein D1 limit (10) dekho. Mere bina yes ke kuch create nahi hoga.

Har command PowerShell mein, folder `step-19-generative-ui-dashboard` ke andar. Pehle Fetch aur Pull origin, phir `Copy-Item ..\step-18-deploy-and-test\package-lock.json .` aur `npm ci` (PowerShell mein chalayein).

## Naya set (step 18 jaise, naam 19)
D1 `learn-mcp-auth-19` (+ migrations), KV `learn-mcp-step-19-cache`, Neon branch `step-19` (parent `step-18`), `.dev.vars`, `npm run db:migrate`, `npm run db:connector`, 4 queues (`learn-mcp-step-19-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`), `npm run deploy`, dono secrets, accounts aur seed (PowerShell mein chalayein). Ids mujhe bhejo, main `wrangler.jsonc` mein likhunga.

## Testing
1. `npm run smoke -- https://learn-mcp-step-19.naila-mcp.workers.dev` (PowerShell mein chalayein).
2. Claude mein 2 alag sawal poochho: "Who should I call this week?" aur "What will the next three months look like?". Dono mein alag panels aane chahiye.
3. Wohi ChatGPT mein. Screenshots `claude.png` aur `chatgpt.png`. Reflection aur tag tumhara.
