# Step 12 notes: Queues

**Live MCP URL:** https://learn-mcp-step-12.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md) for the deploy and the tests in claude.ai and ChatGPT)

The step 11 server, now able to import many orders from a CSV in the background, using a Cloudflare Queue and a dead-letter queue.

## Live tests (6 Dec 2026)

Deployed as `learn-mcp-step-12` (version 24e7db44). In Claude the 12-line sample file gave 8 orders (SO-1204 to SO-1211) and 4 clear failure reasons; ChatGPT, on the same company, saw that import and ran its own (2 created, SO-1212 and SO-1213, 1 failed); an Enterprise account in ChatGPT saw no imports from the other company and could not read its import ID, then ran its own import in its own database. The Cloudflare dashboard shows 3 messages ingested and acknowledged on the main queue, none retried, and nothing in the dead-letter queue. Delivery to the dead-letter queue and removing or demoting a user in the middle of a real import were tested only by the automated tests (see VERIFICATION.md). Screenshots are in this folder.

## What changed from step 11

- `src/imports.ts`: the whole import flow. `parseOrdersCsv` reads the file, `startImport` saves one row per line and puts the good lines on the queue in groups of ten, `processChunk` is the consumer that creates the orders, `recordDeadLetter` is the consumer of the dead-letter queue, `handleQueue` acknowledges or retries each message on its own, and `importStatus` counts the lines.
- `src/import-tools.ts`: two admin-only tools. `bulk_import_orders` (takes the CSV text, answers at once with an `import_id`) and `get_import_status` (counts created, failed, skipped and pending lines, and lists the first 20 problems with their reason).
- `src/index.ts`: the Worker now also exports a `queue()` handler. The same Worker that serves `/mcp` takes the messages off the queue.
- `src/identity.ts`: `lookupRole` was taken out of `resolveIdentity` so the consumer can ask D1 for a user's current role too.
- `db/migrations/0011_imports.sql`: tables `imports` and `import_rows`, both with `org_id` and forced row-level security.
- `wrangler.jsonc`: the queue `learn-mcp-step-12-order-imports` (producer and consumer, batch 5, 3 retries) and its dead-letter queue `learn-mcp-step-12-order-imports-dlq` (with its own consumer). `compatibility_date` is `2026-12-06` (the day this step was created, UTC).
- `data/sample-orders.csv`: 12 lines for the live test, with four deliberately bad lines (a customer that doesn't exist, a product that doesn't exist, a quantity "zero", and a date that is not real).
- Own Worker `learn-mcp-step-12`, own auth D1 `learn-mcp-auth-12`, own KV `CACHE`, own two Hyperdrive configs, Neon branch `step-12` from `step-11`, and its own two queues.
- Tests: new `test/worker/imports.test.ts` (20 tests); the tool list, the write-limit test, the data matrix and the migrations test updated. 210 tests in 14 files.

## Commands (PowerShell, in this folder)

```powershell
npm install
npm run db:migrate    # applies 0011 to the Neon branch step-12 (both databases)
npm test
npm run deploy
```

## How an import runs

1. An admin gives Claude a CSV. `bulk_import_orders` checks the header, rejects lines that are wrong in shape (bad quantity, impossible date), saves every line in `import_rows` (good ones `pending`, bad ones `failed` with the reason), puts the good ones on the queue, and answers with an `import_id`. It creates no order itself.
2. The queue gives the groups to the consumer in the same Worker. For each line the consumer asks D1 whether the user is still an admin, then creates the order and marks the line `created` in one transaction.
3. A line that names a customer or product that doesn't exist is marked `failed` with the reason and the import goes on: retrying can't fix it.
4. If the database itself fails, the consumer throws, the queue tries the group again later (5, 10, 20 seconds), and after the retries the group goes to the dead-letter queue. Its consumer marks the lines that are still pending as `failed`, so the status doesn't stay "running" forever.
5. `get_import_status` counts the lines. `running` while any is pending, then `finished`, `finished_with_problems` or `stopped` (the user lost their admin role).

## Design notes

- **At-least-once delivery means every write must be repeatable.** A line can only be claimed while it is `pending`, the order and the `created` mark are one transaction, and the order carries `request_ref = import:<importId>:<rowNo>` under the unique index from step 11. The tests deliver the same group twice, deliver two copies at the same moment, and simulate a crash after the order was saved but before the line was marked: no order is ever duplicated.
- **Progress is counted, not stored as a number.** A counter on the import would be raised twice by a second delivery. Counting `import_rows` gives the same answer however many times a message arrives.
- **Authority is checked at run time, per order.** The consumer may run long after the request. Before every order it reads the user's role from D1 again. A user who was removed or demoted since starting the import gets the rest of the file `skipped` with the reason. The tests remove a user between two groups, demote one, and remove one in the middle of a group (exactly 3 orders were created, 7 lines skipped).
- **The message is not trusted.** It carries the tenant envelope, but the claim SQL also needs `imports.created_by` to equal the envelope's user and the rows to be visible under the envelope's company (RLS). A forged envelope names no import it may touch and creates nothing.
- **Queue or Workflow?** A queue is for many independent small pieces (here: 500 lines that don't depend on each other). A Workflow (step 13) is for one job with ordered steps, waits and a status. Importing a file line by line is a queue job.
- **Small messages.** Ten lines a message, 500 lines at most, 60,000 characters at most. A full file is 50 messages, each under 5 KB, far below the queue's message size limit. One failing group holds back only its ten lines.
- **Errors that retry and errors that don't.** `InputProblem` (no such customer, no such product) is the line's own fault: mark it and go on. Anything else (the database is unreachable) is thrown so the queue tries again with a longer wait. A message that can never be read (wrong shape) is dropped with a log line, because it would fail forever.
- **The dead-letter queue has a consumer.** Without one, Cloudflare keeps dead messages for four days and then deletes them, and the import would stay "running". Its consumer only records the failure; it creates nothing, so it needs no authority check.
- **Both queue names carry the step number.** A queue has one consumer. If step 13 reused this name, its Worker could take this step's messages.
- **Rate limit.** `bulk_import_orders` counts as one write call (step 11's limit). The 500 orders it causes are not 500 calls.

## Known limits (honest)

- A line creates one order with one product. Orders with several products would need a way to group lines; I kept the file simple.
- Quoted fields can't contain a line break.
- The status tool can only say a group is still `pending`; it can't tell "waiting in the queue" from "being retried". The dashboard shows that (below).
- Nothing stops an admin from importing the same file twice; the second import creates the same orders again, because each import has its own ID. A real client would want a "have I seen this file" check.
- The queue consumer runs in the same Worker as `/mcp`. A very large backlog uses the same Worker's capacity. For this size that is fine.

## Looking ahead: file uploads

Today the CSV is text inside the tool call, so it travels through the model's context and has to stay small (60,000 characters here, a few hundred lines). MCP's File Uploads extension is an experimental draft in which the server returns an upload target (usually a pre-signed URL) and the client sends the file there directly over HTTPS, so the bytes never pass through the model. When clients support it, `bulk_import_orders` would not take `csv` any more. It would return a pre-signed URL for Cloudflare R2 under a key that starts with the company, `org:<orgId>:imports/<importId>.csv`, built with the tenant helpers. After the upload, an R2 event notification (or a second tool call) would put one message on the queue per range of lines, and the consumer would read the lines from R2. The size limit would then be the file's, not the context's. The tenant envelope, the per-order role check and the idempotent writes would all stay exactly as they are. I am not building it now, because Claude and ChatGPT don't send files this way yet.

## Looking at the queues in the Cloudflare dashboard

In the dashboard open **Storage & databases**, then **Queues**. Two queues are listed: `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`. Open one and look at **Metrics** (messages in, backlog, consumer errors) and **Settings** (batch size, retries, dead-letter queue). Open the Worker `learn-mcp-step-12` and its **Logs** to see the lines the consumer prints (only IDs and counts, never customer names).

## Reflection

1. Is step mein samajh aaya ke CSV ke orders background mein Queue se ban sakte hain aur unka status baad mein check kiya ja sakta hai. Queue aik message dobara bhi bhej sakti hai, is liye duplicate order rokna zaroori hai.

2. Mujhe pehle samajh nahi aa raha tha ke background mein import poora hua ya nahi. get_import_status se result dekha aur Cloudflare dashboard mein messages acknowledged aur backlog zero dekha, to process clear hua.

3. Main Cloudflare ki Workflows docs khud parhna chahti hoon, taake samajh sakoon ke kai qadam wala kaam chalane mein Workflow aur Queue ka kya farq hai.
