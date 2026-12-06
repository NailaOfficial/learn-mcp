# Step 13 notes: Cloudflare Workflows

**Live MCP URL:** https://learn-mcp-step-13.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md))

The step 12 server, now able to build a yearly sales report as a durable job: it reads the year's order lines in pages, saves the result, waits for an admin to approve, and only then publishes. It uses a Cloudflare Workflow.

## What changed from step 12

- `src/reports.ts`: the whole run as steps (`begin`, `count-orders`, `read-page-N`, `save-report`, `wait-for-approval`, `publish`), plus the helpers the tools use (`startReport`, `reportStatus`, `approveReport`).
- `src/report-workflow.ts`: `SalesReportWorkflow`, the class Cloudflare runs. It only wraps the real `step` and calls `runReport`.
- `src/report-tools.ts`: three tools. `start_sales_report` (answers at once with a `run_id`), `get_report_status` (read only) and `approve_report` (admins only).
- `db/migrations/0012_sales_reports.sql`: table `sales_reports` (status, step, pages done, summary, approver, reason) with `org_id`, forced row-level security and one live run per company and year.
- `wrangler.jsonc`: the Workflow `learn-mcp-step-13-sales-report` bound as `SALES_REPORT`; own Worker, D1, KV, Neon branch `step-13`, two Hyperdrive configs and two queues.
- Tests: `test/worker/reports.test.ts` (28 tests); older tests updated for the new tools and table. 238 tests in 15 files.

## Commands (PowerShell, in this folder)

```powershell
npm install
npm run db:migrate    # applies 0012 to the Neon branch step-13 (both databases)
npm test
npm run deploy
```

## How a report runs

1. An admin asks for a report for a year. `start_sales_report` saves a `running` row and creates a Workflow instance whose ID is the run ID, then answers at once.
2. The Workflow checks the starter is still a member, counts the lines, and reads them 200 at a time, one step per page. A page's result is only its totals, small enough to be saved by the engine.
3. It saves the summary and goes to `waiting_approval`. Now it sleeps (`step.waitForEvent`, up to 7 days) and uses no CPU.
4. An admin calls `approve_report`, which sends an event to the run. The Workflow wakes and checks again, as of now, that the approver is an admin of this company and the starter is still a member. Only then it publishes.
5. `get_report_status` shows the step, the pages done and, once ready, the numbers.

## Design notes

- **Why a Workflow and not a queue.** This is one job with ordered steps, a long wait and a status. A queue (step 12) fits many independent pieces. A Workflow remembers which steps finished, so a restart carries on instead of starting again.
- **Each step can run twice,** so each write is repeatable: progress only moves a `running` row, the publish keeps the first approver and time, and a finished run is never pulled back.
- **Retries.** A step that throws is tried three more times with longer waits. A wrong answer (the starter is gone) is returned as a result, not thrown, because trying again cannot fix it.
- **Authority is read again at the moment of each important action** (the save and the publish), not taken from when the run began. The approval message itself is trusted for nothing.
- **Small step results.** A page returns totals by month, product and customer, not rows, so the engine's saved state stays small. Money is added in whole paisa so adding pages is exact.
- **A fixed cutoff.** The count step fixes the newest order the pages may read, so orders added during the run cannot shift a page.
- **Failure is recorded.** When retries run out, the run row says `failed` with only the database error code (never the message, which can quote data), and the error is rethrown so the engine shows it as errored.

## Live tests (6 December 2026)

- claude.ai: started a 2026 report, watched it page through, wait for approval, approve it and publish. A second start for the same year returned the same run.
- ChatGPT, same company: saw the same run and numbers.
- Cloudflare dashboard: the Workflow instance shows each step and the wait.
- ChatGPT with an Enterprise account (dedicated database): could not see or approve the other company's run (same "not found" answer), and ran and published its own report.
- Not repeated live: removal or demotion in the middle of a run, and a member refused on approval. Those are covered by the automated tests only.

## Known limits (honest)

- The tests replace the engine's `step` with a stand-in; the real engine (sleep, event, retry timing) is only exercised in the live test.
- Publishing means marking the report `published` in the database. Sending it somewhere (email, a client portal) is not built.
- Approval waits 7 days; a longer or shorter time would be a client decision.
- Only one report per company and year can be live at a time.

## Reflection

1. Step 12 mein Queue se background mein orders banaye the. Is step mein samajh aaya ke Workflow report banane ke qadam sambhalta hai aur waitForEvent se admin ki approval tak ruk sakta hai. Publish karne se pehle dobara check hota hai ke approve karne wala abhi bhi admin hai.

2. ChatGPT mein “account already connected” aaya to Enterprise account jorne mein dikkat hui. Claude ki rehnumai mein browser ka us site ka data clear kiya, phir doosra account connect karke check kiya ke doosri company ka report run nazar nahi aata.

3. Main Cloudflare ki Workflows docs mein khud parhna chahti hoon ke kisi qadam par error aaye to Workflow retry kaise karta hai aur pehle se hua kaam dobara karne se kaise bachta hai.

