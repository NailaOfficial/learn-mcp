# Observability: where to look when something breaks

## What the server writes

- **One log line per tool call** (`event: "tool_call"`): tool, outcome (`ok`, `error`, `asked`, `rate_limited`, `exception`), milliseconds, company ID, user ID, request ID. Never the arguments, results, tokens or customer text (test: `test/worker/security.test.ts`).
- **One log line per audit event** (`event: "audit"`): tool, outcome (`asked`, `confirmed`, `refused_*`, `done`), company, user, request ID. The same events are in the `audit_log` table, which admins read with `read_audit_log`.
- **Traces** (Workers traces, on in `wrangler.jsonc`): Cloudflare records spans for the request, fetches, KV, Durable Object calls and queue handlers by itself. We add custom spans (`src/trace.ts`): `tool <name>` around each tool call, `db.transaction` around each database transaction (with `db.mode` and the company), `queue.sendBatch` and `workflow.create`. Attributes are IDs and names only.

The request ID is the thread that ties them together: it is in the tool log line, the audit rows, the span attributes (`request.id`) and the queue and Workflow envelopes.

## Where to look (Cloudflare dashboard, Workers & Pages, learn-mcp-step-17, Observability)

| Question | Where |
| --- | --- |
| Is it failing right now? | Logs, filter `outcome` = `error` or `exception`; then open the line and copy `requestId` |
| Which tool is slow? | Logs, `event` = `tool_call`, sort by `ms`; or Traces, look for the longest `tool <name>` span |
| Is the database the slow part? | Traces: the `db.transaction` span under that tool span |
| Did a background job run? | Logs for the queue and Workflow, search the same `requestId` |
| Who did this (a removal, an import, a publish)? | `read_audit_log` in Claude or ChatGPT, or the `audit` log lines |
| Is someone looping? | Logs, `outcome` = `rate_limited`, group by `userId` |
| Metrics (requests, errors, duration, CPU time) | Metrics tab of the Worker |

## What to check after the deploy

Make a few tool calls in Claude and ChatGPT (a read, a write, a refused confirmation), then find each in Logs by tool name, open one trace and see the `tool` span with the `db.transaction` span under it, and look at the Metrics tab. Save screenshots (blur anything private).

## Honest limits

- The custom spans are written for Workers tracing as its documentation describes it; I could not see a real trace from here, so the dashboard check after the deploy is the proof.
- Sampling is 100 percent (`head_sampling_rate: 1`), which suits a bootcamp; a busy production server would lower it.
