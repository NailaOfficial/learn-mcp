# Step 15 verification (evidence and honest gaps)

Status: code written and tested locally on 7 Dec 2026. NOT deployed yet: resources, migration 0015 and the live tests are still to be done (see docs/step-15-resources.md in the repo root docs folder).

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

## Not yet verified (to do after deploy)
- Live behaviour in claude.ai and ChatGPT (whether either declares the Events extension; `list_recent_events` is the fallback).
- A real HTTPS receiver getting a signed webhook.
- Queue delivery on Cloudflare (local tests call the consumer directly).
