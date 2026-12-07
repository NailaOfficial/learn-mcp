# Step 14 verification (evidence and honest gaps)

Status: deployed as `learn-mcp-step-14` (https://learn-mcp-step-14.naila-mcp.workers.dev/mcp), tested live in claude.ai and ChatGPT on 7 Dec 2026. Migrations 0013 and 0014 applied to both databases.

## Automated (local, Workers runtime, PGlite)
- Full suite: 16 files, 284 tests pass; `npx tsc` is clean.
- `test/worker/tasks.test.ts` (46 tests) covers:
  - task view mapping for working, input_required, completed, failed, cancelled;
  - 12 versus 18 month window;
  - large report: waits for confirmation, accept, decline, cancel, timeout, malformed answer, wrong confirmer;
  - removal while input_required (run is cancelled, nothing is read), removal seen at tasks/get (run terminated);
  - demotion (admin cancel refused after demotion, allowed again after promotion);
  - cancel terminates the Workflow and a late step cannot resurrect it; cancel on a finished task changes nothing;
  - tenant isolation: another company's get, update and cancel return the same answer as an unknown ID, nothing is sent or stopped;
  - wire: server/discover lists the extension, 401 without token, -32021 without capability, -32602 unknown task, -32020 header mismatch;
  - task creation only for clients that declared the extension; `confirmed` is ignored on that path; write limit applies;
  - the fallback tool refuses more than 12 months until the user has said yes.

## Live evidence (7 Dec 2026)
- Sign-in, seed and embed worked for both companies; the Enterprise company (dedicated database `stockroom_enterprise`) reports 186 orders for 2026 against 203 for the shared company, so the two databases really differ.
- Tenant isolation, live in ChatGPT: the Enterprise account asked for the other company's run and got "No report run with that ID was found in your company."
- Large report, live in claude.ai and ChatGPT: an 18 month report was refused until the user said yes ("Nothing was started"), then built, shown in the TaskStatus widget and approved and published (status `published`, 7 Dec 21:46 PKT, run 2f05d301-189e-4745-a7ba-2b3aa91c37bf). Approval and publication stayed null until asked for.
- Both clients used the fallback tool `generate_sales_report` with `confirmed`. Real Tasks (`resultType: "task"`) were NOT seen live; that path is proved by the automated tests only. It is unknown whether claude.ai or ChatGPT declare the extension.

## Bugs found live and fixed
- ChatGPT picked the older `start_sales_report` for long periods. Fix: tool descriptions now steer any period other than a plain calendar year to `generate_sales_report` (tool descriptions are prompts).
- A live 12 month run blocked an 18 month request and the reply claimed 18 months. Fix: migration 0014 makes the one-live-run rule per company, year and period, and the live-run check includes months.
- The report now says how many months it covers and which months have orders (heading "18 months to Dec 2026", "Orders found: 2025-12 to 2026-11").
- Observed, not a server fault: ChatGPT's text summary once wrote "July 2025 to December 2026"; the server's own widget showed the correct window.

## Honest gaps (not yet verified)
- Live behaviour of `step.waitForEvent` when the event is sent before the Workflow reaches the wait (believed buffered, not seen live).
- Whether claude.ai and ChatGPT declare the Tasks extension today; the fallback tool covers clients that do not (both used the fallback in the live test).
- The fallback `confirmed` flag is a simple two-call fallback; step 16 hardens it with a sealed `requestState`.
- `Mcp-Name` is only checked when the header is present.
- Removal and demotion are proved by automated tests only, not by a live pass.
- The Tasks methods are answered at the HTTP layer because the SDK has no Tasks runtime yet.
