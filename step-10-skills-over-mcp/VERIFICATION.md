# Step 10 verification

Live MCP URL: https://learn-mcp-step-10.naila-mcp.workers.dev/mcp

## Local (cloud session, 2026-12-05)

- `npm run typecheck`: clean (server and widgets).
- `npm test`: 170 passed (12 files). New: `test/worker/skills.test.ts` (shared skill listed with manifest and private cache scope; served files match their digests; the skill names only tools that exist; playbook not listed until written; admin's hostile text stays a quoted line; digest changes with the text; other company cannot list, get or read it; empty and oversized bodies refused) and a playbook test in `test/tenancy/cross-tenant.test.ts` (A, B and a member see only their own playbook; a member's update is a 403). The data matrix covers `company_playbook` (15 tables with forced RLS).

## Live (Naila's PC, 2026-12-05)

Deployed Worker version `59158f0f-0e80-44b2-9ef4-de4506d5623d` at the URL above. Two companies, each with its own sign-in: Primary (shared tier, naila-step10@example.com) and Enterprise (dedicated tier, naila-step10-ent@example.com, 203 seeded orders in `stockroom_enterprise`).

Claude (claude.ai), Primary company: `claude.png`, `claude-2.png` to `claude-5.png`
- The shared skill `monthly-sales-review` loads; `REPORT-FORMAT.md` and the company playbook are read as resources.
- An admin wrote the playbook; the next review followed it (led with the order count, named Al-Noor Traders, friendly tone).
- When the playbook text changed, Claude reported the skill had changed since it was listed, refreshed it and loaded the new version (digest change).

ChatGPT, Primary company: `chatgpt.png`, `chatgpt-2.png`
- ChatGPT could not see the skill (partial client support). It used `get_company_playbook` instead and followed the playbook.

ChatGPT, Enterprise company: `chatgpt-enterprise-1.png` to `chatgpt-enterprise-3.png`
- Tier confirmed as enterprise. "Company playbook: none exists", so the Primary company's playbook did not leak. The review used only Enterprise data.

Tenant isolation: Primary's playbook is invisible to Enterprise, in the tool and in the skill list.

Test data: October 2026 17 orders PKR 490,500; September 15 orders PKR 425,250; August 18 orders PKR 718,400. Screenshots are blurred copies.
