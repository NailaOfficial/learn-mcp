# Step 13 verification

Live MCP URL: https://learn-mcp-step-13.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-06)

- `npm run typecheck`: clean.
- `npm test`: 238 passed (15 files). New in `test/worker/reports.test.ts` (28 tests): a full run (count, pages, save, wait, publish); the page totals add up to the whole year; an empty year; retries (a step that fails twice still finishes, a step that fails four times marks the run `failed` and rethrows); replay changes nothing; removal of the starter (before the run, before the save, while waiting) and demotion or removal of the approver between the approval and the publish all refuse and publish nothing; approvals from a member, from another company or in a wrong shape are refused; the 7 day timeout refuses; a second start returns the live run; two starts at once make one run; an unreachable engine marks the run failed; cross-tenant status, approval and direct SQL find nothing.
- The Workflow logic is tested with a stand-in for the engine's `step` (each test chooses what the engine does). The real engine is exercised only in the live test below.

## Live

Tested on 6 December 2026 against the deployed Worker (version 5e0b6f7a-e9aa-4e86-953a-8016c2d49a87), in claude.ai and in ChatGPT.

| Check | Where | Result |
| --- | --- | --- |
| Start a 2026 report (admin, shared tier) | claude.ai | Run `f4f01c83-e6ba-4aae-8166-14fedea1c4d0` created, answered at once with a run ID |
| Pages read, then `waiting_approval` | claude.ai | Status showed the step and pages done, then waited for approval |
| Approve, then `published` | claude.ai | Published with the totals and the approver |
| Start the same year again while live | claude.ai | Returned the same run (`already_running`), no second run (a 2025 run was also made and the double start repeated: same run came back) |
| Same company in ChatGPT | ChatGPT | Same status and numbers as in Claude |
| Cloudflare dashboard | Workflows page | Every step listed (count, pages, save, wait-for-approval, publish); the wait lasted 6 min 21 s |
| Enterprise isolation (dedicated database `stockroom_enterprise`) | ChatGPT, Enterprise account | List: "Your company has no report runs yet." Status of the shared company's run `f4f01c83...`: "No report run with that ID was found in your company." Approve of that run: same answer, `INVALID_ARGUMENT`, nothing approved. Its own 2026 run `ac18684b-ddca-481d-9d7b-cb49dd532e5e` was created, approved and published (186 orders, 3,881 units, PKR 4,480,250) |

Tenant isolation: a run ID from one company is invisible to another, for both status and approval, and the answer is the same as for an ID that does not exist, so it does not even confirm that the run exists.

### Honest limits of this check

- Removal and demotion in the middle of a run are covered by the automated tests only (the tests replace the engine's `step`). They were not repeated live.
- A member being refused on `approve_report` was not repeated live; the automated tests cover it.
- The real engine (wait, event, retries) was exercised live for the normal path only. A real failure and retry was not forced.
- Publishing only marks the row `published`.

Screenshots are saved in this folder (blurred copies; `claude*.png`, `chatgpt*.png`, `cloudflare-*.png`).
