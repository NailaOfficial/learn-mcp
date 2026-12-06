# Step 11 verification

Live MCP URL: https://learn-mcp-step-11.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-05)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 190 passed (13 files). New in `test/worker/drafts.test.ts`: the draft grows across messages, merges quantities and removes lines; refused changes leave the draft as it was; the draft survives eviction of the object; submit saves the order and clears the draft; wrong names keep the draft editable; a stop after the save does not create a second order; three simultaneous submits create exactly one order; 30 simultaneous calls give exactly 20 slots; 25 simultaneous `add_to_draft` calls give 20 saved and 5 refused; every write tool found in the tool list checks the limit; the allowance returns as the window moves; the same user ID in two companies never shares an object; the alarm clears a draft only after a day without changes.

## Live (2026-12-06)

Deployed as `learn-mcp-step-11` (version f2567b32). Tested in Claude (user naila-step11@example.com, shared tier) and ChatGPT (the same user, plus a second user naila-step11-ent@example.com whose company is on the enterprise tier).

- **Draft across messages (Claude):** one draft for Mehran Stationers grew across messages (10 A4 copy paper, then 4 USB-C cable 1m), `view_draft` showed both lines, then the cable was removed and 3 Wireless mouse added in one call. `submit_draft` saved order SO-1204 (total 21,400 PKR) and cleared the draft; `view_draft` afterwards showed no draft.
- **Rate limit (Claude):** a draft for Rate Test Traders, then many `add_to_draft` calls in one step. Claude sent 23 calls (not the 25 it was asked for; it said so). The first 20 write calls were accepted (1 customer call and 19 mice) and the next 4 were refused with "Rate limit reached: you can make 20 write calls per minute... Nothing was changed by this call", waiting 34, 33, 32 and 31 seconds. The draft then held exactly 19 mice.
- **Same user in two clients:** ChatGPT, connected as the same user, showed the same draft (Rate Test Traders, 19 Wireless mouse) that Claude had built.
- **Isolation between users and companies:** in ChatGPT the Enterprise account first reported no draft, then made its own draft (customer Test Stores, 2 USB-C cable 1m). Claude's draft for the first user was unchanged afterwards (19 mice, Rate Test Traders).
- Screenshots of these tests are in this folder.
