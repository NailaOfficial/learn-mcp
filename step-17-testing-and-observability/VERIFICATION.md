# Step 17 verification (evidence and honest gaps)

Live server: https://learn-mcp-step-17.naila-mcp.workers.dev/mcp (deployed and tested on 10 Dec 2026).

## Automated, run on Naila's own Windows machine
- `npm run check:architecture`: "Architecture check passed (8 rules)" (`screenshots/architecture-check-passed.png`).
  - The first run failed with `invalid option` and a syntax error. Cause: Git on Windows had turned the `.sh` files into CRLF line endings, which bash cannot read. Converting the scripts back to LF fixed it. The same screenshot shows both runs.
- `npm run check:architecture:selftest`: the clean copy passes and each of R1, R2, R3, R3b, R4, R5, R5b, R5c, R6, R7 and R8 fails when its violation is planted; a missing `src/` exits 2 (`screenshots/architecture-selftest.png`).
- `npm test`:
  - First run: 356 tests passed, but 3 suites in `test/db` failed with `HookTimeoutError: Hook timed out in 10000ms` in `beforeAll` (`screenshots/tests-db-timeout-failures.png`). They build a fresh PGlite database and apply every migration, which took longer than the default 10 s with 21 workers starting at once.
  - Fix: `hookTimeout: 120_000` for the db project in `vitest.config.ts` (commit f90b152). The db project alone then passed (4 files, 39 tests, 27 s).
  - Full run after the fix: 21 files, 390 tests, all passed in 189 s (`screenshots/tests-all-green.png`).
  - I did not prove that CPU contention was the cause. The change was made on that reading and the tests passing afterwards is the only evidence.

## Live in claude.ai (admin of Naila Ameer's company)
- `list_my_companies`: company and role admin (`screenshots/claude-company-role.png`). Both the step 16 and step 17 connectors were on in that chat, so Claude listed both; the step 17 connector is the one that matters.
- `get_sales_summary`: 186 orders, Rs 4,480,250, with the widget (`screenshots/claude-sales-summary.png`).
- `search_sales_policy` "What is our returns policy?": Returns policy, line 3, similarity 0.585 against a threshold of 0.55, abstained: no (`claude.png`).

## Live in ChatGPT (same admin account)
- Company "Naila Ameer's company", role Admin (`screenshots/chatgpt-company-role.png`).
- The first wording ("search the sales policy for the returns rule") returned no match. This is the abstain-below-threshold behaviour working as designed, not an error, but it shows the result depends on the wording.
- Second wording ("What is our returns policy? Quote the line and say which document it came from."): the four Returns policy lines, each with document and line number (`chatgpt.png`).

## Logs and traces (Cloudflare Observability)
- Searching `tool_call` in Events found three log events, one per `search_sales_policy` call (`screenshots/observability-tool-call-events.png`). The event detail has `tool`, `outcome` ("ok"), `ms`, `orgId`, `userId` and `requestId`, and no tool arguments (`screenshots/observability-event-detail.png`).
- One trace (`screenshots/observability-trace.png`): the custom span `tool search_sales_policy` (2.04 s) has `db.transaction` (1.13 s) and its `connect` nested inside it. A second `db.transaction` (1.02 s) sits beside the tool span, earlier in the request; I think it is the membership and role check, but I did not confirm that from the code or the dashboard.
- The whole trace took 5.05 s, which is slow for one call. The time is spread over the D1 queries, KV, the Durable Object call and the two database connections; I did not look into why.
- The trace list is in `screenshots/observability-trace-list.png`.

## Not verified
- `npm run evals` against the real Claude API: not run (needs a paid API key and Naila's yes). `evals/eval-baseline.json` therefore still holds the starting value.
- The GitHub Actions workflow has not run in the fork.
- Only `search_sales_policy` was checked for the trace nesting; other tools were not.
- The 5 s trace and the two different wordings in ChatGPT are observations, not fixes.
