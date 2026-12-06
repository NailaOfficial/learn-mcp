# Step 13 verification

Live MCP URL: https://learn-mcp-step-13.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-06)

- `npm run typecheck`: clean.
- `npm test`: 238 passed (15 files). New in `test/worker/reports.test.ts` (28 tests): a full run (count, pages, save, wait, publish); the page totals add up to the whole year; an empty year; retries (a step that fails twice still finishes, a step that fails four times marks the run `failed` and rethrows); replay changes nothing; removal of the starter (before the run, before the save, while waiting) and demotion or removal of the approver between the approval and the publish all refuse and publish nothing; approvals from a member, from another company or in a wrong shape are refused; the 7 day timeout refuses; a second start returns the live run; two starts at once make one run; an unreachable engine marks the run failed; cross-tenant status, approval and direct SQL find nothing.
- The Workflow logic is tested with a stand-in for the engine's `step` (each test chooses what the engine does). The real engine is exercised only in the live test below.

## Live

Not done yet.
