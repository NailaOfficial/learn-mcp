# Step 11 notes: Durable Objects

**Live MCP URL:** https://learn-mcp-step-11.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md) for the deploy and the tests in claude.ai and ChatGPT)

The step 10 server, now also keeping each signed-in user's draft order and a write-call counter in a Durable Object.

## What changed from step 10

- `src/user-state.ts`: the `UserState` Durable Object (SQLite storage), one per user, named `org:<orgId>:user:<userId>` with `tenantObjectName`. It holds the draft (customer, products and quantities), the list of recent write calls, and sets an alarm.
- `src/draft-tools.ts`: four new tools. `add_to_draft` (set the customer, add products, remove products), `view_draft`, `clear_draft`, `submit_draft`.
- `submit_draft` saves the draft as a real order with the same `createOrder` function `create_order` uses, and clears the draft only after the order is saved.
- `db/migrations/0010_order_request_ref.sql`: `orders.request_ref` with a unique index on `(org_id, request_ref)`. The draft's ID goes there, so a retried submit finds the order that already exists instead of creating a second one.
- Rate limit: at most 20 write-tool calls per user per minute (sliding window, exact). Every tool that writes checks it first (`checkWriteLimit` in `src/server.ts`): `create_order`, the three draft write tools, and the admin tools. A refused call says how many seconds to wait and that nothing was changed.
- Alarm: set a day after every change to the draft. If the draft is still untouched, it is cleared.
- `wrangler.jsonc`: the `USER_STATE` binding and a `new_sqlite_classes` migration. `compatibility_date` is `2026-12-05` (the day this step was created, UTC).
- Own Worker `learn-mcp-step-11`, own auth D1 `learn-mcp-auth-11`, own KV `CACHE`, Neon branch `step-11` from `step-10`.
- Tests: new `test/worker/drafts.test.ts` (19 tests); the tool-list test in `sales.test.ts` updated; the migrations test lists 0010. 190 tests.

## Commands (PowerShell, in this folder)

```powershell
npm install
npm run db:migrate    # applies 0010 to the Neon branch step-11 (both databases)
npm test
npm run deploy
```

## Design notes

- **Why a Durable Object and not KV or Neon.** The limit must be exact: if 30 calls arrive at the same moment, exactly 20 may pass. A Durable Object handles one request at a time and its counting method has no `await` inside, so two calls can never both read the same count. KV can be a minute out of date, and a counter in Neon would add database load for something that lasts a minute. The test sends 30 simultaneous calls to one object and checks that exactly 20 are allowed, and 25 simultaneous `add_to_draft` calls through the real tool (20 saved, 5 told to wait).
- **The /mcp handler is still stateless.** A fresh `McpServer` is built for each request; the only state is behind the verified user in the Durable Object. This is different from the old `McpAgent` pattern of one object per MCP session.
- **Never trust the name from input.** The object name comes from the verified company and user. No tool takes an ID. A test checks the input schema of every draft tool for `org`, `user` or `tenant` fields, and another test shows that the same user ID in two companies gets two separate objects.
- **Submit is two steps so it can be retried.** `beginSubmit` locks the draft (edits are refused, so it can't change under the order) and hands back the draft and its ID. The order is saved in Neon with the ID as `request_ref`. Only then `finishSubmit` clears the draft. If the Worker stops in between, the retry finds the order and only clears the draft (`alreadyCreated: true`). If the name of a customer or product is wrong, nothing is saved, the draft is opened for edits again and the user can fix it. A test simulates a stop after the save, and another sends three submits at the same moment and checks exactly one order exists.
- **Order creation is serialized per company.** `createOrder` takes the per-company advisory lock first (before it looks for an existing `request_ref`), so two submits for one draft wait for each other. The unique index is the second lock.
- **What an idle object costs.** After the alarm clears the draft and no calls are recent, the object has nothing to do. Cloudflare removes it from memory and bills nothing while it is idle; the next call wakes it and its saved state is read again (a test evicts the object and checks the draft is still there).
- **Known limit.** The rate limit counts calls per user, in one object, in one place. It is not a defence against a flood of requests to the Worker itself (that is for the network layer, step 16).
- **Test runtime date.** `wrangler.jsonc` has the creation date, 2026-12-05. The installed `workerd` (1.20261123) only accepts dates up to 2026-11-30, so `vitest.config.ts` runs the tests with that date, as `wrangler dev` falls back by itself. The deployed Worker uses 2026-12-05.
- **Why this account is on Workers Paid.** Durable Objects with SQLite storage and the Worker's Hyperdrive configs (two per step) need more room than the free plan gave. The account was moved to the Workers Paid plan ($5 per month) before this step. It is the only extra cost, and the account's resources and their cleanup are listed in `docs/costs-and-cleanup.md`.

## Live tests (2026-12-06)

Results are in [VERIFICATION.md](VERIFICATION.md). In short: the draft grew across messages and was submitted as order SO-1204 (Claude); exactly 20 write calls per minute were accepted and the rest refused with a wait time (Claude); the same user saw the same draft in ChatGPT; a second user on an enterprise company saw no draft of the first user and kept a separate one (ChatGPT), and the first user's draft was unchanged afterwards.

## Reflection (Naila)

1. Is step mein samajh aaya ke draft order ko messages ke darmiyan kaise sambhal kar rakha jata hai. Durable Object draft aur calls ki ginti sambhalta hai, jabke final order Neon mein save hota hai.
2. Mujhe pehle clear nahi tha ke do users ke drafts alag reh rahe hain ya nahi. ChatGPT mein Enterprise account se draft banaya, phir Claude mein pehle user ka draft dobara dekha to woh bilkul waisa hi tha.
3. Main Cloudflare ki Durable Objects docs mein alarms ke bare mein khud parhna chahti hoon, taake samajh sakoon ke 24 ghante se istemal na hone wala draft kaise saaf hota hai.
