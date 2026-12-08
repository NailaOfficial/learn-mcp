# Step 14 notes: Tasks

**Live MCP URL:** https://learn-mcp-step-14.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md))

The step 13 server, now able to hand a long sales report to a client as a task. A client that declares the Tasks extension gets a task handle (the Workflow run ID) and can read it with `tasks/get`, answer it with `tasks/update` and stop it with `tasks/cancel`. A report over 12 months waits in `input_required` until the person who started it confirms. Other clients use the fallback tool `generate_sales_report`.

## Client support status

The [MCP client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (checked 7 December 2026) shows no Tasks support for Claude (web), Claude Desktop or ChatGPT. That matches what I saw: both used the fallback tool and never received a task. The task path is proved by automated tests (47 tests in `test/worker/tasks.test.ts`), not by a live client.

## Live tests (7 December 2026)

- claude.ai: asked for an 18 month report, was asked to confirm, built it, waited for approval, published. It noticed the report covered only 12 months (a bug, fixed below).
- ChatGPT: picked the old start tool and also got 12 months. After the fix, a new separate 18 month run was built (heading "18 months to Dec 2026", orders found 2025-12 to 2026-11), then approved and published by an admin.
- ChatGPT Enterprise account: the other company's run ID gave "No report run with that ID was found in your company."

## Bugs found live and fixed

- Tool descriptions steer any period other than a plain year to `generate_sales_report`.
- Migration 0014: one live run per company, year and number of months (a waiting 12 month run was blocking the 18 month request).
- ChatGPT's own text once said "July 2025 to December 2026"; the widget showed the true window.

## Known limits (honest)

- Real Tasks not seen live (see above).
- Removal or demotion while a task waits: automated tests only.
- The fallback `confirmed` flag is a simple two-call fallback; step 16 hardens it.
- `Mcp-Name` header is checked only when present.

## Reflection

1. Is step mein samajh aaya ke lambi report ko task ki tarah chalaya ja sakta hai aur zaroorat par user se confirmation li ja sakti hai. Hamare live tests mein Claude aur ChatGPT ne fallback tool use kiya; asal Tasks wala raasta automated tests mein check hua.

2. Testing mein 18 mahine ki report maangi thi, lekin 12 mahine wala purana run rukawat ban raha tha aur report bhi 12 mahine ki ban rahi thi. Claude ke saath masla check karke rule theek karwaya, phir dobara test kiya. Ab report mein cover hone wale mahine bhi saaf nazar aate hain.

3. Main MCP Tasks ki documentation khud parhna chahti hoon, taake samajh sakoon ke chalte hue task ko cancel karne par background kaam aur uska status kaise sambhalte hain.
