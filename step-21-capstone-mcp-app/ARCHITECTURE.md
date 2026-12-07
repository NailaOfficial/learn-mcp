# Architecture rules for this server

When an agent writes most of the code, nobody reads every line, so these rules are the control. `scripts/check-architecture.sh` checks each one on every push (CI) and fails, naming the rule, file and line. `scripts/test-architecture.sh` plants a violation for each rule and proves the check catches it.

Status of each rule: **proposed by Claude from what the code does today. The owner (Naila) decides**: read each one, change or remove what you don't agree with, and write your decision in NOTES.md. An agent may propose a change to a rule, but never changes a rule and the code it governs in the same commit.

| # | Rule | Why | Where it may appear |
| --- | --- | --- | --- |
| R1 | Only `src/db.ts` imports the `pg` driver. | One place opens connections, so no tool can skip the tenant step. | `src/db.ts` |
| R2 | Only `src/db.ts` calls `set_config` or names `app.tenant_id`. | The company for row-level security is set in one helper, per transaction. | `src/db.ts` |
| R3 | `idFromName(...)` is only called with `tenantObjectName(...)`. | Durable Object names always start with the company and come from verified IDs, never tool input. | `src/user-state.ts` |
| R4 | Only the tenant and settings modules use the `CACHE` KV namespace. | Cache keys are built with the tenant helpers, so one company can't read another's entry. | `src/tenant.ts`, `src/settings.ts` |
| R5 | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` and the database connection string are read only where they are used. | Fewer places can leak a secret. | auth files, `src/confirm.ts`, `src/db.ts` |
| R6 | No `McpAgent`, no `@modelcontextprotocol/sdk` (v1). | The server is stateless (`createMcpHandler`) on SDK v2. | nowhere |
| R7 | No import or path that reaches into another step folder. | Each step is self-contained. | nowhere |
| R8 | No tool input schema has a company or user field (`orgId`, `org_id`, `userId`, `user_id`, `tenant`). | The company and user always come from the verified token. | nowhere |
| R9 | The inventory tables (`products`, `suppliers`, `stock_movements`, `purchase_orders`, `po_lines`) are named in SQL only in `src/inventory.ts`. | Every stock change and purchase order goes through functions that check stock, status and role in one place; a tool file can't run its own query and skip a check. | `src/inventory.ts` |

## What the check can and cannot do

It searches the text of `src/`. It cannot follow code: a helper that hides a forbidden call behind another name would pass, and a rule about runtime behaviour (for example "every tool checks the role") needs tests, not a search. If `src/` is missing or a search breaks, the check fails (exit 2) rather than passing.

## Not covered yet (ideas for rules you may want)

- "Tools and widgets never import `src/db.ts`" is not a rule, because the tools legitimately receive a `Db` object and import its type.
- "Every tool that writes calls the write limit first" needs a test, not a search.
