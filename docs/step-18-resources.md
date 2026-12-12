# Step 18: resource commands (Naila ke liye)

Pehle faisla (NOTES.md mein likho): staging ke liye poora naya set banana hai ya nahi. Free plan mein D1 ki limit 10 hai, `docs/costs-and-cleanup.md` dekho. Production ke bina step 18 nahi chalta; staging optional hai lekin practice rollback aur CI ke liye chahiye.

Har command PowerShell mein, folder `step-18-deploy-and-test` ke andar. Pehle Fetch aur Pull origin. Phir `Copy-Item ..\step-17-testing-and-observability\package-lock.json .` aur `npm ci` (PowerShell mein chalayein).

## Production (step 17 jaise, naam 18)
D1 `learn-mcp-auth-18` (+ migrations apply), KV `learn-mcp-step-18-cache`, Neon branch `step-18` (parent `step-17`), `.dev.vars`, `npm run db:migrate`, `npm run db:connector`, 4 queues (`learn-mcp-step-18-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`), `npm run deploy`, dono secrets, accounts aur seed. Ids mujhe bhejo.

## Staging (agar haan)
- D1: `npx wrangler d1 create learn-mcp-auth-18-staging` (PowerShell mein chalayein), phir `npx wrangler d1 migrations apply learn-mcp-auth-18-staging --remote --env staging` (PowerShell mein chalayein).
- KV: `npx wrangler kv namespace create learn-mcp-step-18-staging-cache` (PowerShell mein chalayein).
- Neon branch `step-18-staging` (parent `step-18`), us ki owner string `.dev.vars` mein DATABASE_URL, phir `npm run db:migrate` (PowerShell mein chalayein).
- Hyperdrive: `$env:STAGE="staging"; npm run db:connector` (PowerShell mein chalayein).
- Queues (4): `learn-mcp-step-18-staging-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` (har ek `npx wrangler queues create <naam>`, PowerShell mein chalayein).
- Ids mujhe bhejo, main `wrangler.jsonc` ke `env.staging` mein likhunga. Phir `npm run deploy:staging` (PowerShell mein chalayein) aur dono secrets `--env staging` ke saath.
- Staging data: `$env:STAGE="staging"; npm run db:seed -- <email>` aur embed (PowerShell mein chalayein).

## GitHub (CI/CD)
Fork mein Settings: Secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`), Environments `staging` aur `production` (production mein tum Required reviewer). Token Cloudflare dashboard se "Edit Cloudflare Workers" template se banta hai. Ye secrets kabhi chat mein mat bhejo.

## Testing
`npm run smoke -- https://learn-mcp-step-18.naila-mcp.workers.dev` (PowerShell mein chalayein), phir `TEST-PLAN.md` Claude, Claude Desktop, ChatGPT mein, phir practice rollback (`RELEASE.md`). Screenshots, Reflection tumhari.
