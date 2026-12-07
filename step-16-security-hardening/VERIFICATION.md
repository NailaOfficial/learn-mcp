# Step 16 verification (evidence and honest gaps)

Status: code written and tested locally on 8 Dec 2026. NOT deployed yet: resources, migration 0016 and the live tests are still to be done (see docs/step-16-resources.md).

## Automated (local, Workers runtime, PGlite)
- `npx tsc` clean; full suite run with `npm test` (see the count in the commit message).
- `test/worker/confirm.test.ts` (15 tests): both confirmation paths, wrong word, changed or other user's state, token for another tool or other arguments, `confirmed: true` ignored, nothing asked when nothing is lost.
- `test/worker/security.test.ts` (9 tests): audit rows, admin-only and per-company audit, logs without arguments or secrets, untrusted-text notes, injected customer name, read limit, no `innerHTML` in widgets, sealed value holds no company or user ID.
- Older suites updated to confirm before irreversible calls; `audit_log` added to the RLS table list and the data matrix (20 tables).

## Not yet verified (to do after deploy)
- Which clients declare elicitation in claude.ai and ChatGPT, and how each shows the form.
- Real Workers Logs output.
- Expired and other-audience tokens (see SECURITY.md gaps).
