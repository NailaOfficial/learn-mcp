# Step 16: kal ke resource commands (Naila ke liye, ek ek karke)

Code pehle se tayyar hai. Yeh woh kaam hain jo sirf tum kar sakti ho. Har command PowerShell mein, folder `step-16-security-hardening` ke andar chalani hai. Koi naya resource sirf tumhari haan ke baad banta hai, aur kisi purane step ka kuch delete nahi hota.

Pehle GitHub Desktop mein **Fetch origin** phir **Pull origin**.

1. `cd step-16-security-hardening` (PowerShell mein chalayein), phir `Copy-Item ..\step-15-events\package-lock.json .` (PowerShell mein chalayein), phir `npm ci` (PowerShell mein chalayein).
2. `npx wrangler whoami` (PowerShell mein chalayein).
3. D1: `npx wrangler d1 create learn-mcp-auth-16` (PowerShell mein chalayein), `database_id` mujhe bhejo. Phir `npx wrangler d1 migrations apply learn-mcp-auth-16 --remote` (PowerShell mein chalayein).
4. KV: `npx wrangler kv namespace create learn-mcp-step-16-cache` (PowerShell mein chalayein), `id` bhejo.
5. Neon console: branch `step-16`, parent `step-15`. Owner connection string lo.
6. `Copy-Item .dev.vars.example .dev.vars` (PowerShell mein chalayein). `.dev.vars` mein `DATABASE_URL` (step-16 branch), `BETTER_AUTH_SECRET` aur `REQUEST_STATE_SECRET` (dono lambi random strings, 32+ characters) likho.
7. Migration 0016 (audit log): `npm run db:migrate` (PowerShell mein chalayein). Sirf `0016` naya apply hona chahiye.
8. Hyperdrive: `npm run db:connector` (PowerShell mein chalayein). Do `id` bhejo.
9. Queues (4), alag alag (PowerShell mein chalayein):
   - `npx wrangler queues create learn-mcp-step-16-order-imports`
   - `npx wrangler queues create learn-mcp-step-16-order-imports-dlq`
   - `npx wrangler queues create learn-mcp-step-16-events`
   - `npx wrangler queues create learn-mcp-step-16-events-dlq`
10. Jab main ids `wrangler.jsonc` mein likh kar push kar dun: Pull karo, `npm run deploy` (PowerShell mein chalayein).
11. Secrets (deploy ke baad), dono (PowerShell mein chalayein):
   - `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put BETTER_AUTH_SECRET`
   - `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put REQUEST_STATE_SECRET`
12. Accounts aur data: `https://learn-mcp-step-16.naila-mcp.workers.dev/sign-in` par `naila-step16@example.com` aur ek enterprise account. Phir `npm run db:seed -- <email>`, `npm run tenant:set-tier -- <enterprise email> enterprise`, `npm run db:seed -- <enterprise email> --db enterprise`, `npm run embed -- <email>`, `npm run embed -- <enterprise email> --db enterprise` (sab PowerShell mein chalayein).
13. Claude aur ChatGPT mein connector `Stockroom Step 16` (URL: `https://learn-mcp-step-16.naila-mcp.workers.dev/mcp`).

## Live test (NOTES.md ke mutabiq)

Policy document replace, clear draft, remove member: har ek par confirmation poochhna chahiye. Galat word likho: kuch nahi badalna. Sahi word: ho jaye. `read_audit_log` mein asked, confirmed, done dikhein. Member account se audit log aur remove_member 403. Screenshots `claude.png` aur `chatgpt.png` (refused request aur confirmation dikhta hua). Reflection tum apni zubaan mein likho.
