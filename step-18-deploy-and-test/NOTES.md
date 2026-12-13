# Step 18 notes: Deploy and test across clients

**Live MCP URL:** https://learn-mcp-step-18.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md); this URL works once the step is deployed)

This step is mostly process around the step 17 server (no new tools):

- **Environments** (`wrangler.jsonc`): the top level is production (`learn-mcp-step-18`); `env.staging` is a second Worker (`learn-mcp-step-18-staging`) with its own D1, KV, Neon branch, two Hyperdrive configs, four queues, Workflow and Durable Objects. Scripts: `npm run deploy:staging`, `npm run deploy:production` (`npm run deploy` = production). Custom domain: see the comment at the bottom of `wrangler.jsonc`.
- **CI/CD** (`.github/workflows/step-18-cicd.yml`): every push tests; a merge to main deploys staging and smoke-tests it; the evals gate runs the choice-only evals and blocks on a drop below `evals/eval-baseline.json`; production waits for your approval (GitHub environment `production` with you as required reviewer).
- **Smoke test** (`npm run smoke -- <url>`), **secrets check** (`npm run secrets:check`, also in CI).
- **Cross-client test plan** (`TEST-PLAN.md`, 31 tools plus flows) and **release checklist** (`RELEASE.md`, with the practice rollback).

## Decisions

1. Staging: Alag staging Worker nahi banaya. Filhal Step 18 ke production Worker par smoke test aur dono clients ki testing ki. Alag staging hoti to production ko chhuye baghair changes check karna behtar hota; yeh kaam abhi baqi hai.

2. Custom domain: Custom domain nahi lagaya, workers.dev ka URL use kiya. Filhal bootcamp ki deployment aur testing ke liye isi URL par kaam ho raha tha, is liye naya domain lene ki zaroorat mehsoos nahi hui.

3. Client differences: ChatGPT mein sales widget timeout hua aur usne apna chart bana diya. Claude mein confirmation box takreeban 122 seconds baad expire hua. Samajh aaya ke aik hi server ko dono clients mein alag test karna zaroori hai; sirf jawab aa jana widget ke sahi chalne ka saboot nahi.

4. Rollback: Haan, practice rollback karna chahti hoon. Pehle current working version note karwayein, phir data aur database schema ko chhuye baghair chhoti harmless change deploy karwayein. Uske baad rollback aur smoke test karenge. Result hone ke baad hi NOTES mein completed likhein.

## Practice rollback: done (production Worker, 10 Dec 2026)

Staging na hone ki wajah se yeh production par kiya, sirf health page par ek harmless field `release: "rollback-practice"` jod kar. Working version `2503189e-3974-4339-9f52-0b22207d73a4` note ki, deploy kiya (naya version `9d9c6b83-e964-4603-9a02-6425b18da5e4`, health page par `release` nazar aaya), phir `npx wrangler rollback 2503189e-3974-4339-9f52-0b22207d73a4 -m "practice rollback" -y` chalaya. SUCCESS aaya, health page se `release` hat gaya aur `npm run smoke` mein "Smoke test passed" aaya. Local change `git checkout` se wapas kar di. Pehli koshish mein galat ID likhne se "version could not be found" aaya; `versions list` se ID copy karne par theek hua. Details `VERIFICATION.md` mein hain.

## What the evals gate can and cannot do

It runs part 1 (the model chooses a tool, nothing runs) against the tool snapshot in the repo, not against the staging server itself. It catches a reworded tool description or a renamed tool. It cannot catch a runtime bug; the smoke test and the test plan do that. Part 2 (real tool calls) needs an OAuth token, so it is not in CI.

## Known limits

- The CI workflow has never executed, and no staging environment exists on Cloudflare. The production deploy, smoke test and a practice rollback were run by hand.
- `wrangler versions deploy` gradual rollout is written from Cloudflare's documentation and not tried.
- The staging block in `wrangler.jsonc` still has TODO resource IDs, because staging was not created.

## Reflection

1. Is step mein samajh aaya ke deploy hone ke baad bhi server ka smoke test aur Claude aur ChatGPT mein actual testing zaroori hai.

2. ChatGPT mein widget timeout hua to uska banaya hua chart dekh kar widget ko pass nahi maana. Dono clients ke results alag note kiye, taake jo chala aur jo nahi chala woh saaf rahe.

3. Main staging aur rollback ke bare mein khud parhna chahti hoon, khaas taur par yeh ke purana code wapas lane par database ki nayi migration ke saath kya masla aa sakta hai.

**Project defence video:** https://youtu.be/jKMZLoLP2Nc
