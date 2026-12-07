# Step 17 verification (evidence and honest gaps)

Status: code written and tested locally on 8 Dec 2026. NOT deployed yet.

## Automated
- Full suite with `npm test` plus `npx tsc` (390 tests pass, tsc clean).
- `tool-snapshot.test.ts`, `evals-core.test.ts` (new); everything from step 16 still passes.
- `npm run check:architecture` passes on the code; `npm run check:architecture:selftest` plants a violation for each of the 8 rules and shows the check fails (and that a missing `src/` exits 2).

## Not verified
- `npm run evals` against the real Claude API (needs the key and a yes).
- Traces and custom spans in the Cloudflare dashboard (after deploy).
- The GitHub Actions workflow has not run (it runs in the fork after a push).
