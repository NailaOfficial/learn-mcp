# Release checklist

Production is the Worker `learn-mcp-step-19`; staging is `learn-mcp-step-19-staging`. Every release goes to staging first.

## Versioning and changelog

- Version number in `package.json`: patch (1.0.1) for a fix, minor (1.1.0) for a new tool or field that old clients can ignore, major (2.0.0) when a tool is renamed or removed or an input changes in a way that breaks a client.
- Renaming a tool or changing a required input is the risky kind of change: a model that learned the old shape may call it wrongly. Do it in a major release and run the evals first.
- Every release adds a section to `CHANGELOG.md`: what changed, which tools, which migrations, and how to undo it.

## Before the release

1. `npm test`, `npm run typecheck`, `npm run check:architecture`, `npm run secrets:check` all pass.
2. A new database migration? It must work with the OLD code too (add columns and tables; remove things in a later release), because the old version is still serving while the migration runs and during a rollback.
3. `npm run evals` score is not below `evals/eval-baseline.json`. If the tool snapshot changed on purpose, the snapshot test and the evals were run again and the new snapshot is committed.
4. Deploy to staging (`npm run deploy:staging`, or merge to main), run `npm run smoke -- <staging url>`, then the rows of `TEST-PLAN.md` that the release touches.

## Gradual rollout

Cloudflare can send a share of requests to the new version first.

1. `npx wrangler versions upload` (uploads the new version without serving it) and note the version ID.
2. `npx wrangler versions deploy <new-id>@10 <old-id>@90`: 10 percent to the new version. Watch for 10 to 15 minutes.
3. If clean, `npx wrangler versions deploy <new-id>@100`.

Note: gradual rollout does not apply the Durable Object migration to a split deployment, so a release that adds a Durable Object class or a migration tag is deployed at 100 percent after staging has passed.

## What to watch after each release (Logs and Traces, see OBSERVABILITY.md)

- Logs: `outcome` = `error` or `exception` should not rise; `rate_limited` should not jump.
- Traces: the `tool <name>` spans keep their usual duration; `db.transaction` is not slower.
- Audit: `read_audit_log` shows normal asked, confirmed and done rows, no run of `refused_invalid` (it could mean the signing secret changed).
- Run `npm run smoke -- <production url>`.

## Rollback

1. `npx wrangler deployments list` shows recent deployments and `npx wrangler versions list` the versions.
2. `npx wrangler rollback <previous-version-id>` (leave the ID out to go to the previous one) puts the old code back in seconds. Run the smoke test again.
3. A database migration is NOT undone by a rollback. This is why migrations must be compatible with the old code (check 2 above). If a migration itself is the problem, write a new forward migration that fixes it; never edit a migration that already ran.
4. A rollback does not change secrets or queues. If the problem was a secret, put the old one back with `wrangler secret put`.
5. Write what happened in CHANGELOG.md.

## Practice rollback (do this once, on staging)

1. Deploy staging, note the version ID (`npx wrangler versions list --env staging`).
2. Make a harmless visible change (for example the health page's version string), deploy staging again, and check the health page shows it.
3. `npx wrangler rollback <first-version-id> --env staging`, then the health page shows the old value. Run the smoke test.
4. Paste the commands and what you saw in NOTES.md.
