# Step 10 verification

Live MCP URL: https://learn-mcp-step-10.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-05)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 170 passed (12 files). New: `test/worker/skills.test.ts` (shared skill listed with manifest and private cache scope; served files match their digests; the skill names only tools that exist; playbook not listed until written; admin's hostile text stays a quoted line; digest changes with the text; other company cannot list, get or read it; empty and oversized bodies refused) and a playbook test in `test/tenancy/cross-tenant.test.ts` (A, B and a member see only their own playbook; a member's update is a 403). The data matrix covers `company_playbook` (15 tables with forced RLS).

## Live (Naila's PC)

Pending.
