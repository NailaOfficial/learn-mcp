# Step 20 verification (evidence and honest gaps)

Status: deployed 10 Dec 2026 (Worker learn-mcp-step-20, own D1, KV, two Hyperdrive configs, four queues, Workflow, Neon branch step-20). Stripe was called in TEST mode (a sandbox) only.

## Automated
- `test/worker/billing.test.ts`: signature check (tampered, wrong secret, old, missing); the limit on the server; twenty simultaneous calls cannot pass it; a member is refused the upgrade; a session recorded for company A can't change company B even when its metadata names B; a duplicate event applies once; an older event doesn't undo a newer one; cancellation returns the company to Free; Free has no reports or imports; the big-report question states its cost; `SHOW_UPGRADE=false` drops the link, the tool and the prices.
- Cancellation while work is queued: `imports.test.ts` and `reports.test.ts` (save and publish steps).
- `test/db/rls.test.ts`: `company_billing` and `stripe_events` are in the data matrix; `billing_refs` is unreachable by the connector except through the two functions.
- `npm run check:architecture` with the new rule R9, `npm run secrets:check`, `tsc`, widgets build. Full suite: see the commit message.

## Live (10 and 11 Dec 2026, enterprise company `Naila Ameer Enterprise`, signed in as its admin)
Stripe setup: `npm run stripe:setup` created the two prices (Team $19, Business $79) in the Stripe sandbox; a webhook destination (`charming-wonder`) listens to `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted` at `/stripe/webhook`; both secrets were uploaded with `wrangler secret put` (never pasted in a chat or committed).

- Free plan, claude.ai: `get_my_plan` showed the plan widget, Free, 0 of 150 units, the three plans (`screenshots/claude-plan-free.png`). ChatGPT showed the same (`chatgpt.png`, `screenshots/chatgpt-plan-free.png`).
- Free plan, report refused by the server in both clients: "Your company's Free plan doesn't include reports and bulk imports ... Nothing was done", no units used (`screenshots/claude-report-refused-on-free.png`, `screenshots/chatgpt-report-refused-on-free.png`).
- Upgrade in claude.ai: `upgrade_plan` returned a URL-mode box naming checkout.stripe.com and saying payment happens on Stripe's page, not in the chat (`screenshots/claude-upgrade-url-box.png`). I paid with Stripe's test card 4242 4242 4242 4242 on Stripe's own page (`screenshots/stripe-checkout-test-card.png`, `screenshots/stripe-checkout-paid.png`) and Stripe sent me back to the Worker's `/billing/success` page (`screenshots/billing-success-page.png`).
- The signed webhook changed the plan: `get_my_plan` then showed Team (active), 3,000 units, reports and imports included (`claude.png`, `screenshots/claude-plan-team.png`). This is a real signature check and a real redirect, not a stub.
- Team plan, report: `generate_sales_report` for three months built the report (33 orders, 651 units, Rs 751,800), waited for approval (`screenshots/claude-report-built-1.png`, `-2.png`, `claude-report-answer.png`). Approving asked me to type `publish` (`screenshots/claude-publish-confirm-box.png`); then the report was "built and published" (`screenshots/claude-report-published-1.png`, `-2.png`).

## Not verified
- The upgrade was tested in claude.ai only. ChatGPT was only used for the Free-plan checks (plan widget and report refused); I did not buy a plan from ChatGPT.
- In claude.ai the assistant first said the upgrade had not happened (the box had timed out) and then corrected itself after checking the plan. The plan itself was correct (Team); the first sentence was the assistant's mistake, not the server's.
- Business plan, cancellation, a repeated webhook delivery and a failed payment were not tried live (the automated tests cover them with a stub).
- The ChatGPT directory listing with `SHOW_UPGRADE=false` was not tried; only the code path is tested.
- Claude Desktop, a phone and the paid report in ChatGPT were not tested.
- A cross-tenant test of billing was run only in the automated suite (a session recorded for company A cannot change company B); the live test used one company.
