# Step 20 verification (evidence and honest gaps)

Status: code and docs written 8 Dec 2026. NOT deployed. Stripe NOT called.

## Automated
- `test/worker/billing.test.ts`: signature check (tampered, wrong secret, old, missing); the limit on the server; twenty simultaneous calls cannot pass it; a member is refused the upgrade; a session recorded for company A can't change company B even when its metadata names B; a duplicate event applies once; an older event doesn't undo a newer one; cancellation returns the company to Free; Free has no reports or imports; the big-report question states its cost; `SHOW_UPGRADE=false` drops the link, the tool and the prices.
- Cancellation while work is queued: `imports.test.ts` and `reports.test.ts` (save and publish steps).
- `test/db/rls.test.ts`: `company_billing` and `stripe_events` are in the data matrix; `billing_refs` is unreachable by the connector except through the two functions.
- `npm run check:architecture` with the new rule R9, `npm run secrets:check`, `tsc`, widgets build. Full suite: see the commit message.

## Not verified
- A real Stripe test-mode purchase, the real signature header, the success and cancel pages, the `stripe:setup` script.
- The URL-mode elicitation in Claude and ChatGPT (whether each client opens the page).
- The plan widget in each client.
- That ChatGPT's reviewers accept the `SHOW_UPGRADE=false` listing.
