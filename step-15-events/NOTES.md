# Step 15 notes: Events

**Live MCP URL:** https://learn-mcp-step-15.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md); this URL works once the step is deployed)

The step 14 server, now able to tell clients when something happens. It has two events:

- `order.created`: an order was saved. Payload: order number, date, total, currency, customer name.
- `sales.threshold_reached`: a month's sales passed the company's threshold (company settings). Sent once for each month and threshold. Admins only.

Clients that support the Events extension (`io.modelcontextprotocol/events`) can call `events/list`, `events/poll` (read everything after a cursor) and `events/subscribe` (webhook delivery). Every other client uses the fallback tool `list_recent_events`, which reads the same data.

## How an event travels

1. A tool saves an order. In the same database transaction, `createOrder` writes the event to the `event_outbox` table (the transactional outbox pattern). If the order rolls back, so does the event.
2. After the commit, the tool sends one small message ("company X has new events") to the events queue. The message carries no event data.
3. The queue consumer asks the company's `CompanyEvents` Durable Object who is subscribed, checks each subscriber's current role in D1, reads their events from the outbox after their cursor, and posts them one by one, signed. The cursor moves after each success.
4. Poll and `list_recent_events` read the same outbox, so no way of getting events can miss one that another way has.

Why it is safe: the event is saved or not saved together with the order, so a rolled-back order never sends one and a failed queue send after the commit never loses one (the next message, or a poll, picks it up). Delivery is at least once; the receiver deduplicates on `webhook-id`, which is the event ID, and the cursor makes a repeated message send nothing twice.

## Decision: where subscriptions live

I used one Durable Object per company (`org:<orgId>`), not one per user in `UserState`.

- A company-wide event such as `sales.threshold_reached` must reach every subscribed admin. With one object per user, the sender would have to find every user's object first. With one object per company it reads one list.
- The cost: that object holds every member's subscriptions, so it is one place that must never mix two companies up. It cannot: its name comes from the verified company ID, never from tool input, so a company only ever reaches its own object.
- A person's draft order and write counter stay in `UserState`, because they are private to the person.

## Client support status

The [MCP client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) is the source for this. The Events extension is Beta (the SEP is Final), so support in Claude and ChatGPT may be partial. Check the matrix on the day of testing and write the result here. Whatever the matrix says, `list_recent_events` works in both clients because it is an ordinary tool.

## Example flow: from an event to a report

1. The company sets a threshold: `update_company_settings` with `sales_threshold`.
2. An order pushes a month over it. `sales.threshold_reached` is saved with that month and total.
3. The user asks Claude or ChatGPT "what is new?". The model calls `list_recent_events` and sees the threshold event.
4. The tool description tells the model to offer a sales report for that month with `generate_sales_report` and to ask first. For more than 12 months, step 14's task confirmation asks the user once more. The report is shown in the report widgets from steps 13 and 14.
5. For an `order.created` event, `get_order` gives the full order.

## How to trigger each event and see it arrive

- `order.created`: ask the model to create an order (`create_order`), then `list_recent_events`. The new event is the last one.
- `sales.threshold_reached`: as an admin, set `sales_threshold` to 1 with `update_company_settings`, then create an order in a month that has no orders yet (for example with `order_date` 2020-03-10, or today's date if this month has none). `list_recent_events` shows the threshold event once; a second order in the same month adds only `order.created`.
- Members see only `order.created`, even if they ask for the threshold event by name.

## Known limits (honest)

- Push (`events/stream`) is not built; poll and webhook are.
- A live webhook to a real public receiver could not be tried by me; the tests use a stand-in receiver. The signature, verification and URL checks are tested.
- The outbox is never purged; a real system would keep a retention window.
- A public host name that resolves to a private address cannot be caught inside a Worker (no DNS lookup). The URL check is the first lock; Cloudflare's own network is the second.
- `Mcp-Name` is checked only when the header is present, and `maxAgeMs` in `events/poll` is accepted but not applied (every event after the cursor is returned, so nothing is ever cut off).

## Defence video (milestone step)

Step 15 is a milestone: record the project defence yourself (up to five minutes, in your own words) and add the link here.

## Reflection

1. Is step mein samajh aaya ke order ke saath uska event bhi aik hi transaction mein save karna kyun zaroori hai. Agar koi masla aaye to dono rollback ho jate hain, aisa nahi hota ke order ban jaye lekin uska event reh jaye.

2. Admin, member aur Enterprise accounts badal kar testing karte waqt confusion hui, khaas taur par jab dono companies ka naam aik jaisa tha. Claude ki madad se company ID check ki, phir clear hua ke kis company se connected hoon aur kis account ka result dekh rahi hoon.

3. Main webhook ke bare mein khud parhna chahti hoon ke doosre system ko notification bhejte waqt signature kaise check hota hai aur delivery fail ho to dobara bhejne ka tareeqa kya hota hai.
