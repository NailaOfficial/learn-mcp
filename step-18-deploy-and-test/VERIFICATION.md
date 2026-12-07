# Step 18 verification (evidence and honest gaps)

Status: code and docs written 8 Dec 2026. NOT deployed.

## Automated
- `npx wrangler deploy --dry-run` and `--env staging --dry-run` both bundle and list the right bindings (staging with TODO ids).
- `npm run secrets:check` passes, and fails when a connection string or an API key is planted.
- Full suite and `tsc`: see the commit message.

## Not verified
- The GitHub Actions workflow (never run), the production approval gate, the smoke test against a real deployment, the rollout and rollback commands, any custom domain.
- The test plan in claude.ai, Claude Desktop and ChatGPT.
