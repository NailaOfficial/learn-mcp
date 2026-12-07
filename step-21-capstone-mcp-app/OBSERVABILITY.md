# Observability: where to look when something breaks

## What the server writes

- **One log line per tool call** (`event: "tool_call"`): tool, outcome (`ok`, `error`, `asked`, `rate_limited`, `exception`), milliseconds, company ID, user ID, request ID. Never the arguments, results, tokens or supplier and product text (test: `test/worker/tenancy.test.ts`, logs).
- **One log line per audit event** (`event: "audit"`): tool, outcome (`asked`, `confirmed`, `refused_*`, `done`), company, user, request ID. The same events are in the `audit_log` table, which admins read with `read_audit_log`.
- **Traces** (Workers traces, on in `wrangler.jsonc`): Cloudflare records spans for the request, fetches, KV and Durable Object calls by itself. We add custom spans (`src/trace.ts`): `tool <name>` around each tool call and `db.transaction` around each database transaction (with `db.mode` and the company). Attributes are IDs and names only.

The request ID ties them together: it is in the tool log line, the audit rows and the span attributes (`request.id`).

## Where to look (Cloudflare dashboard, Workers & Pages, learn-mcp-step-21, Observability)

| Question | Where |
| --- | --- |
| Is it failing right now? | Logs, filter `outcome` = `error` or `exception`; copy the `requestId` |
| Which tool is slow? | Logs, `event` = `tool_call`, sort by `ms`; or Traces, the longest `tool <name>` span |
| Is the database the slow part? | Traces: the `db.transaction` span under that tool span |
| Who submitted, received or cancelled this order? | `read_audit_log` in Claude or ChatGPT, or the `audit` log lines |
| Is someone looping? | Logs, `outcome` = `rate_limited`, group by `userId` |
| Metrics (requests, errors, duration, CPU time) | Metrics tab of the Worker |

## What to check after the deploy

Make a few calls in Claude and ChatGPT (a stock read, a movement, a draft order, a refused cancel), find each in Logs by tool name, open one trace and see the `tool` span with the `db.transaction` span under it, and look at the Metrics tab. Save screenshots (blur anything private).

## Honest limits

- The custom spans are written for Workers tracing as its documentation describes it; the code author could not see a real trace, so the dashboard check after the deploy is the proof.
- Sampling is 100 percent (`head_sampling_rate: 1`), which suits a bootcamp; a busy production server would lower it.
