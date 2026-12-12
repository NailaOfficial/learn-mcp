# Step 15 verification (evidence and honest gaps)

Status: code written and tested locally on 7 Dec 2026. Deployed on 8 Dec 2026 as `learn-mcp-step-15` (live tests below).

## Automated (local, Workers runtime, PGlite)
- Full suite: 17 files, 357 tests pass; `npx tsc` is clean.
- `test/worker/events.test.ts` (72 tests) covers:
  - the outbox: written with the order, rolled back with it, deduplicated by event ID, a retried draft writes no second event, cause recorded;
  - the cursor: strictly after the last event, no repeat and no skip, same-time events get different positions, malformed cursors refused;
  - the threshold event: fires once for the order that crosses the line, again for another month, never when the threshold is 0;
  - tenant isolation: another company's cursor, enterprise database, no company set, separate subscription objects, no cross delivery;
  - roles: admin and member lists, -32024 for a member, `list_recent_events` hides the threshold event even by name;
  - the wire: events/list, poll (null cursor, paging, bad params, -32023, -32024, -32020), subscribe (verification, -32027 reasons, -32026, -32602 for 15 URL cases, bad secrets, refresh, limits, -32025), unsubscribe;
  - signing: secret format, HMAC signature, headers, no redirects, timeout;
  - delivery: once and in order, cursor, retry after failure, dropped after 8 failures, duplicate message, queue ack/retry/dead letter, `announceEvents` never throws;
  - authority: removed and demoted subscribers are terminated and nothing is sent; a failing role lookup retries instead of dropping.
- `test/db/*` and the data matrix include `event_outbox` (migration 0015, forced RLS, table count 19).

## Live tests, 8 Dec 2026 (claude.ai and ChatGPT)
The first connection was the enterprise-tier company (dedicated database), then the shared-tier company was tested second. Both companies are named "Naila Ameer's company", so the proof is by company id, checked with a read-only query on the auth database.
- Admin: set `sales_threshold` to 1, created order SO-1204 (900 PKR), `list_recent_events` showed `order.created` and `sales.threshold_reached` (`claude.png`).
- A second order (SO-1205, 450 PKR) added only `order.created`, no second threshold event (`screenshots/second-order-no-repeat-threshold.png`).
- Member of the same company saw only the two `order.created` events, never the threshold event (`screenshots/member-only-order-created.png`).
- ChatGPT, connected to the same company, listed the same three events for an admin (`chatgpt.png`).
- Tenant isolation: connected as the admin of the shared-tier company, `list_recent_events` returned no events, so SO-1204 and SO-1205 from the other company never appear (`screenshots/tenant-isolation-shared-company.png`).

## Not yet verified
- Whether claude.ai or ChatGPT declares the Events extension (`list_recent_events` is the fallback they used).
- A real HTTPS receiver getting a signed webhook.
- Queue delivery on Cloudflare end to end (local tests call the consumer directly).
