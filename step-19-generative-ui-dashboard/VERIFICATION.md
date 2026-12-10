# Step 19 verification (evidence and honest gaps)

Live server: https://learn-mcp-step-19.naila-mcp.workers.dev/mcp (Worker `learn-mcp-step-19`, deployed 10 Dec 2026, smoke test passed 4 of 4 checks).

## Automated
- `test/worker/dashboard.test.ts`: forecast maths, panel order, every panel builds, estimate label, bad input, no company sees another's names.
- Tool list, widget list and cross-tenant resource tests updated for `show_dashboard` and `dashboard.html`.
- The tool snapshot (`evals/tools.snapshot.json`) was regenerated twice, after the two description changes below.

## Live test in claude.ai (connector "Stockroom Step 19")
The connector was connected to the **enterprise** company (`Naila Ameer Enterprise's company`, role admin). It holds the same demo data as the shared company (203 orders, Rs 4,869,800), so the dashboard behaves the same; the shared company was not tested on this step.

| Question | First try | After fixing the tool descriptions |
| --- | --- | --- |
| "Who should I call this week?" | Claude used `get_sales_summary`, `list_orders`, `list_recent_events`; no dashboard. | With the connector named in the question: `show_dashboard` with **Top customers by revenue** + **Latest orders** (the mapping in the tool description). |
| "What will the next three months look like?" | Claude used `answer_business_question` three times and made its own forecast from the numbers; no dashboard. | `show_dashboard` with **Revenue by month** + **Estimate for the next three months**: dashed line, `estimate` badge, and the note that it does not know about seasons, promotions or new customers. Dec 2026 398,630; Jan 2027 387,267; Feb 2027 375,904. |

What the evidence says:
- The model picked **different panels for different intents**, which is the point of the step.
- The first tries failed because older tools (`get_sales_summary`, `list_orders`, `answer_business_question`) also looked like good answers. I changed the descriptions in two rounds (open questions go to `show_dashboard`; forecasts must come from its forecast panel). After round 2 the forecast question used the dashboard.
- Even after the fix, Claude sometimes called one older tool first (`answer_business_question monthly_revenue`, then the dashboard). The dashboard was shown, but not as the only call.
- One test run (the "who to call" question without naming the connector) did not use Stockroom at all: Claude searched past chats and reused the figures of an earlier chat. That answer is not evidence and was not used. Naming the connector in the question fixed it; a real user may not do that.
- The forecast is a straight-line estimate and labelled so; Claude's own written answer still added extra commentary (for example "380k to 400k is realistic") that is its own opinion, not the server's.

Screenshots (blurred): `claude.png` (the forecast widget) and `screenshots/`: the successful runs `claude-call-*` and `claude-forecast-*`, and the failed first tries (`claude-call-first-try-past-chats`, `claude-forecast-first-try-*`) kept on purpose.

## Live test in ChatGPT (plugin "Stockroom Step 19", same enterprise account)
- First attempt: the chat used the old **Stockroom Step 18** plugin (still switched on), so it is not evidence for this step. The step 19 plugin was then connected in Plugins settings (it had only been created, not connected), and Step 19 was chosen in the chat. Screenshot of that wrong try: `screenshots/chatgpt-first-try-used-step-18.png`.
- "Who should I call this week?": "Opened Sales dashboard" with **Top customers by revenue** + **Latest orders**, the same panels as in Claude. ChatGPT also called `list_orders` once for Mehran Stationers, so it was not a single call.
- "What will the next three months look like?": "Opened Sales dashboard" with **Revenue by month** + dashed **Estimate for the next three months** (estimate badge, note about seasons, promotions and new customers). Dec 2026 398,630; Jan 2027 387,267; Feb 2027 375,904, total 1,161,801: identical to the figures in Claude, because the server computes them. No widget timeout this time.
- ChatGPT's own sentences around the widget (for example "ease gradually", suggested conversations) are its words, not the server's.
- ChatGPT screenshots: `chatgpt.png` and `screenshots/chatgpt-*`.

## Not verified
- Claude Desktop, a phone, dark mode.
- Only the enterprise company was connected (in both clients); the shared company was not tested.
- The 20 dashboard eval prompts (e31 to e50) were not run against the API (paid; waiting for an explicit yes). So the "which tool and panels" result above comes from two manual questions, not from a measured score.
- CI for this step has never executed.
