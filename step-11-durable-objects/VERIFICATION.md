# Step 11 verification

Live MCP URL: https://learn-mcp-step-11.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-05)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 190 passed (13 files). New in `test/worker/drafts.test.ts`: the draft grows across messages, merges quantities and removes lines; refused changes leave the draft as it was; the draft survives eviction of the object; submit saves the order and clears the draft; wrong names keep the draft editable; a stop after the save does not create a second order; three simultaneous submits create exactly one order; 30 simultaneous calls give exactly 20 slots; 25 simultaneous `add_to_draft` calls give 20 saved and 5 refused; every write tool found in the tool list checks the limit; the allowance returns as the window moves; the same user ID in two companies never shares an object; the alarm clears a draft only after a day without changes.

## Live

Not deployed yet.
