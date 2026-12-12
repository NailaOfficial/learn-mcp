# Step 15: kal ke resource commands (Naila ke liye, ek ek karke)

Code pehle se tayyar hai (357 tests pass). Yeh woh kaam hain jo sirf tum kar sakti ho. Har command PowerShell mein, folder `step-15-events` ke andar chalani hai. Koi naya resource sirf tumhari haan ke baad banta hai, aur kisi purane step ka Worker, D1, KV, queue ya Workflow kabhi delete nahi hota.

Pehle GitHub Desktop mein **Fetch origin** phir **Pull origin** karo, taake `step-15-events` folder tumhare computer par aa jaye.

1. Folder mein jao aur lock file copy karo (lock file repo mein nahi hoti):
   - `cd step-15-events` (PowerShell mein chalayein)
   - `Copy-Item ..\step-14-tasks\package-lock.json .` (PowerShell mein chalayein)
   - `npm ci` (PowerShell mein chalayein)
2. Login check (pichli baar expire hua tha): `npx wrangler whoami` (PowerShell mein chalayein). Agar error aaye to `npx wrangler login`.
3. Sign-in database (D1):
   - `npx wrangler d1 create learn-mcp-auth-15` (PowerShell mein chalayein): output ka `database_id` mujhe bhejo, main `wrangler.jsonc` mein likh dunga.
   - `npx wrangler d1 migrations apply learn-mcp-auth-15 --remote` (PowerShell mein chalayein): `y` likho.
4. Cache (KV): `npx wrangler kv namespace create learn-mcp-step-15-cache` (PowerShell mein chalayein): output ka `id` mujhe bhejo.
5. Neon console: project `learn-mcp-2` mein branch `step-15` banao, parent `step-14`. Phir us branch ki owner connection string (role `neondb_owner`) lo.
6. Local settings file:
   - `Copy-Item .dev.vars.example .dev.vars` (PowerShell mein chalayein)
   - `.dev.vars` kholo: `DATABASE_URL` mein step-15 branch ki owner string likho. `BETTER_AUTH_SECRET` ki jagah koi lambi random string likho (sirf local ke liye). Yeh file kabhi commit nahi hoti.
7. Migration 0015 (event outbox) dono databases par: `npm run db:migrate` (PowerShell mein chalayein). Sirf `0015` naya apply hona chahiye.
8. Hyperdrive (dono, caching off): `npm run db:connector` (PowerShell mein chalayein). Do `id` print honge (pehla HYPERDRIVE, doosra HYPERDRIVE_ENTERPRISE): mujhe bhejo.
9. Queues (4): yeh chaaron alag alag chalao:
   - `npx wrangler queues create learn-mcp-step-15-order-imports` (PowerShell mein chalayein)
   - `npx wrangler queues create learn-mcp-step-15-order-imports-dlq` (PowerShell mein chalayein)
   - `npx wrangler queues create learn-mcp-step-15-events` (PowerShell mein chalayein)
   - `npx wrangler queues create learn-mcp-step-15-events-dlq` (PowerShell mein chalayein)
10. Jab main `wrangler.jsonc` mein sab ids likh kar push kar dun: Pull karo, phir `npm run deploy` (PowerShell mein chalayein). Pehli baar Durable Object `CompanyEvents` ki migration `v2` apne aap lagegi.
11. Secret (deploy ke baad): `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put BETTER_AUTH_SECRET` (PowerShell mein chalayein). Agar poochhe ke Worker nahi mila, to deploy dobara check karo.
12. Accounts aur data: `https://learn-mcp-step-15.naila-mcp.workers.dev/sign-in` par `naila-step15@example.com` (shared company) aur ek enterprise account banao. Phir:
   - `npm run db:seed -- naila-step15@example.com` (PowerShell mein chalayein)
   - `npm run tenant:set-tier -- <enterprise email> enterprise` (PowerShell mein chalayein), phir `npm run db:seed -- <enterprise email> --db enterprise` (PowerShell mein chalayein)
   - `npm run embed -- naila-step15@example.com` aur `npm run embed -- <enterprise email> --db enterprise` (PowerShell mein chalayein)
13. Claude aur ChatGPT mein connector `Stockroom Step 15` jodo (URL: `https://learn-mcp-step-15.naila-mcp.workers.dev/mcp`).

## Live test (NOTES.md ke "How to trigger" ke mutabiq)

- Admin ke taur par "update company settings, sales_threshold 1" kaho, phir "ek order banao (Mehran Stationers, USB-C cable 1m, quantity 2)", phir "what is new?" (list_recent_events). `order.created` aur `sales.threshold_reached` dono dikhne chahiye.
- Dusra order banao: sirf `order.created` naya aana chahiye.
- Member account se: sirf `order.created`.
- Enterprise company: apni alag events, shared company ki nahi.
- Screenshots: `claude.png` aur `chatgpt.png` (event dikhta hua). Defence video milestone step ki wajah se tumhari apni awaaz mein.
