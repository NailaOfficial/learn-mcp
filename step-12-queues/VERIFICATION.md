# Step 12 verification

Live MCP URL: https://learn-mcp-step-12.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-06)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 210 passed (14 files). New in `test/worker/imports.test.ts`: the CSV is read with quotes, defaults and clear reasons for bad lines; a missing header column, an empty file and 501 lines are refused; starting an import saves every line, queues only the good ones in groups of ten and creates no order; a queue that can't be reached marks the lines failed and says so; the consumer creates one order per good line and records the bad ones with the reason; the same group delivered twice, or two copies at the same moment, creates nothing extra; a crash between "order saved" and "line marked" reuses the order that exists; a user removed between groups, a user demoted between groups, and a user removed in the middle of a group each stop the import (3 orders created, 7 lines skipped in the last case); a message naming another user or another company creates nothing; a finished group is acknowledged and an unreadable message is dropped; a failing group is retried with a longer wait each time; a group in the dead-letter queue marks its pending lines failed and never touches finished ones; a real import through the tools and the local queue finishes by itself and another company can't see it; members get a 403; `data/sample-orders.csv` gives 8 created and 4 failed; a 500-line file is 50 small messages. The data matrix now covers `imports` and `import_rows` (17 tables with forced row-level security).

## Live

Not deployed yet. This section is filled in after the deploy and the tests in Claude and ChatGPT.
