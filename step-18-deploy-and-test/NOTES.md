# Step 18 notes: Deploy and test across clients

**Live MCP URL:** https://learn-mcp-step-18.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md); this URL works once the step is deployed)

This step is mostly process around the step 17 server (no new tools):

- **Environments** (`wrangler.jsonc`): the top level is production (`learn-mcp-step-18`); `env.staging` is a second Worker (`learn-mcp-step-18-staging`) with its own D1, KV, Neon branch, two Hyperdrive configs, four queues, Workflow and Durable Objects. Scripts: `npm run deploy:staging`, `npm run deploy:production` (`npm run deploy` = production). Custom domain: see the comment at the bottom of `wrangler.jsonc`.
- **CI/CD** (`.github/workflows/step-18-cicd.yml`): every push tests; a merge to main deploys staging and smoke-tests it; the evals gate runs the choice-only evals and blocks on a drop below `evals/eval-baseline.json`; production waits for your approval (GitHub environment `production` with you as required reviewer).
- **Smoke test** (`npm run smoke -- <url>`), **secrets check** (`npm run secrets:check`, also in CI).
- **Cross-client test plan** (`TEST-PLAN.md`, 31 tools plus flows) and **release checklist** (`RELEASE.md`, with the practice rollback).

## Decisions to write here (yours)

1. Staging: do you create a full second set of resources (see `docs/step-18-resources.md` for the count) or deploy staging only for the practice rollback and then leave it? Free plan limits (10 D1 databases) matter.
2. Custom domain: do you have one to use, or do you stay on `workers.dev`?
3. Which client behaved differently in the test plan, and your guess why.

## What the evals gate can and cannot do

It runs part 1 (the model chooses a tool, nothing runs) against the tool snapshot in the repo, not against the staging server itself. It catches a reworded tool description or a renamed tool. It cannot catch a runtime bug; the smoke test and the test plan do that. Part 2 (real tool calls) needs an OAuth token, so it is not in CI.

## Known limits

- Nothing here has run yet: the workflow has never executed, and no environment exists on Cloudflare.
- `wrangler versions deploy` gradual rollout is written from Cloudflare's documentation and not tried.
- The staging block has TODO resource IDs until you create the resources.

## Reflection

(To be written by Naila in her own words: what she learned, what was hard and how she got past it, what she will learn next on her own.)
