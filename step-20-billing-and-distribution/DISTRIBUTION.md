# Step 20: Distribution (listing Stockroom in Claude's and ChatGPT's directories)

Status: **drafted 8 Dec 2026, nothing submitted.** Claude wrote this from the checklist in the `build-mcp-app` skill and the book; before you submit anything, open each directory's current page and check every line yourself, because the rules change. Anything marked **MISSING** is something only you (or Stockroom) can supply.

## 1. What each directory is

- **Claude's Connectors Directory**: remote MCP servers listed for all Claude users. A reviewer connects with a test account and runs the tools.
- **ChatGPT's plugin directory** (ChatGPT Plugins): listed servers appear to ChatGPT users. OpenAI's guidelines do not allow a listed plugin to show plans, promote upgrades or link to checkout (their section 5.1).

## 2. The two listings, side by side

| | Claude listing | ChatGPT listing |
| --- | --- | --- |
| Worker setting | `SHOW_UPGRADE=true` | `SHOW_UPGRADE=false` |
| `upgrade_plan` tool | present | **absent** |
| `get_my_plan` | plan, usage and the plans table | only the company's own plan and usage (no prices, no plans, no "upgrade" line) |
| At the limit | message with a Stripe link for an admin | "Ask your company admin about the plan." (no link, no price) |
| Limits | on | **on** (the limits are the same) |

Because a Worker has one value per deployment, a ChatGPT listing needs its own deployment, for example the staging environment: `env.staging.vars.SHOW_UPGRADE = "false"` (see `wrangler.jsonc`). Customers who want to pay still pay through Stockroom's own website or the Claude connector, never through the ChatGPT listing. Decide which of your deployments is which, and write it in `NOTES.md`.

## 3. Review checklist (complete each line before submitting)

| # | Check | Where it stands |
| --- | --- | --- |
| 1 | Server reachable on a public HTTPS URL at `/mcp`, no IP allow-listing | Done once deployed (step 18 release checklist) |
| 2 | Streamable HTTP, standard MCP, no client-specific APIs | Done (AGENTS.md) |
| 3 | OAuth 2.1 sign-in with Client ID Metadata or dynamic client registration, audience-bound tokens | Done in step 4; **check the directory's current redirect URI list** (MISSING: confirm each client's callback URL is accepted) |
| 4 | Every tool has a clear name, description, correct annotations (`readOnlyHint`, `destructiveHint`) | Done and snapshot-tested (step 17) |
| 5 | No tool takes a company or user ID; tenant isolation tests pass | Done (cross-tenant suite) |
| 6 | Tool results are small and paginated | Done (steps 2, 6) |
| 7 | Destructive actions ask the user first | Done (step 16 confirmations) |
| 8 | Widgets: self-contained, themed, no checkout or card field inside | Done; the plan widget has no payment form |
| 9 | Payment happens outside the chat; plan changes only by Stripe's signed webhook | Done (this step) |
| 10 | Test mode only in this bootcamp | Done (`STRIPE_SECRET_KEY` must start `sk_test_`); **MISSING: live Stripe account and a decision about going live is Stockroom's, not part of the bootcamp** |
| 11 | Privacy policy at a public URL | Draft below; **MISSING: a real URL** |
| 12 | Terms of service | Draft below; **MISSING: a real URL** |
| 13 | Support contact | **MISSING: a real email address** |
| 14 | Test account for reviewers (see section 5) | Plan below; **MISSING: create it** |
| 15 | Screenshots in the sizes each directory asks for | **MISSING: take them** (section 6) |
| 16 | Logo and short description | **MISSING** |
| 17 | Server name, one-line description and example prompts | Draft in section 7 |

## 4. Privacy policy and terms (drafts)

These are teaching drafts, **not legal advice**. A lawyer for Stockroom must review them before they are published.

**Privacy policy (draft).** Stockroom's connector reads a company's order, customer and product records to answer questions in the AI assistant the person is using. It keeps each company's data separate, and a person only reaches their own company's data. The connector stores: account and company membership (sign-in data), the company's business records that the company itself loaded, a log of security-relevant actions (who, what, when, with no typed text), counts of usage per company per month, and the company's plan. Payment card details are handled only by Stripe and are never seen or stored by Stockroom. Stockroom does not sell data and does not use a company's records to train models. A company's administrator can ask for their company's data to be exported or deleted by contacting the support address. Data is stored with Cloudflare (Workers, KV, D1, Durable Objects) and Neon (PostgreSQL); the retention periods are: **MISSING: Stockroom decides** (for example, business records until the company asks for deletion; audit log 12 months).

**Terms of service (draft).** The connector is provided as is for business use. A company is responsible for its users and for the data it loads. Plans have monthly usage limits; when a limit is reached the connector stops doing work until the next month or an upgrade. Subscriptions renew monthly through Stripe and can be cancelled at any time; the plan returns to Free when the subscription ends. Reports and bulk imports are included only on paid plans. **MISSING: governing law, refund policy and liability wording, which Stockroom's lawyer supplies.**

## 5. Test account plan for reviewers

A reviewer must be able to run every tool without our help and without paying.

1. Create a company "Directory Review Ltd" in the deployed server and put it on the **Business** plan by hand for the review (a row in `company_billing`, with `npm run db:seed` for the sample data), so every tool, including reports and imports, works.
2. Create two accounts in it: `reviewer-admin@...` (admin) and `reviewer-member@...` (member), so the reviewer can see both the admin tools and a member's 403s.
3. Seed the demo sales data and the policy documents (`db:seed`, `embed`).
4. Write the sign-in details in the directory's private reviewer form, **never in this repo**. Rotate the passwords after the review.
5. Provide a short script of prompts to try (section 7).
6. For a Claude listing only: also give the reviewer a Stripe **test** card (4242 4242 4242 4242) so they can try the upgrade page; the plan changes after the webhook arrives. For the ChatGPT listing there is no upgrade path at all.

## 6. Screenshots to take (you, in Claude and ChatGPT)

1. `get_my_plan` widget showing plan and usage.
2. A dashboard (`show_dashboard`) answering one question.
3. The orders widget and the order form.
4. A limit message, and the upgrade page opening outside the chat (Claude listing only).
5. A report running and its status widget.

Keep your name and the work tabs visible as in your other screenshots, blur anything unrelated, and never put an unblurred original in the repo.

## 7. Listing text (draft)

- **Name:** Stockroom
- **One line:** Ask your sales data questions, build orders and dashboards, and run reports for your distribution business, in Claude or ChatGPT.
- **Example prompts:** "How are we doing this quarter?"; "Who should I call this week?"; "Create an order for Quetta Corner: 12 wireless mice"; "Show my plan and usage."; "Build the 2026 sales report."

## 8. What is still missing before you could submit

Privacy-policy and terms URLs, a support email, a logo, screenshots, the reviewer accounts, the directory's current redirect/CIMD requirements, a separate deployment for the ChatGPT listing, retention periods, and legal review. The code side is ready; the rest is Stockroom's business decisions.
