# Step 16 verification (evidence and honest gaps)

Status: deployed on 9 Dec 2026 as `learn-mcp-step-16` and tested live in Claude and ChatGPT (below). Code and local tests from 8 Dec 2026.

## Automated (local, Workers runtime, PGlite)
- `npx tsc` clean; full suite run with `npm test` (see the count in the commit message).
- `test/worker/confirm.test.ts` (15 tests): both confirmation paths, wrong word, changed or other user's state, token for another tool or other arguments, `confirmed: true` ignored, nothing asked when nothing is lost.
- `test/worker/security.test.ts` (9 tests): audit rows, admin-only and per-company audit, logs without arguments or secrets, untrusted-text notes, injected customer name, read limit, no `innerHTML` in widgets, sealed value holds no company or user ID.
- Older suites updated to confirm before irreversible calls; `audit_log` added to the RLS table list and the data matrix (20 tables).

## Live tests, 9 Dec 2026 (screenshots in `screenshots/`, blurred copies)
- **Claude, admin** (Naila Ameer's company): `clear_draft` asks for the word `clear`. Typing `yes` gives "The confirmation did not match... Nothing was done" and the draft stays (`wrong-word-refused.png`). Typing `clear` gives `Cleared: true` (`right-word-cleared.png`).
- **Claude, admin**: `add_policy_document` on "Returns policy" asks for the document name. A wrong word is refused, then the right name replaces the document (`policy-replace-confirmed.png`).
- **Claude, admin**: `read_audit_log` shows `asked`, `refused_mismatch`, `confirmed` and `done` rows for both actions, with no arguments or secrets in them (`audit-log-claude.png`, `claude.png`).
- **Claude, member** (same company, invited and joined): `read_audit_log` and `remove_member` both return `Forbidden (403) ... only for company admins` and nothing changes (`member-403-audit-log.png`, `member-403-remove-member.png`).
- **ChatGPT, admin**: connected to the same company as admin, and `read_audit_log` returns the same rows (`chatgpt-admin-role.png`, `chatgpt-audit-log.png`, `chatgpt.png`).
- Claude showed the confirmation as a form ("requests your input"), so elicitation works in claude.ai.

## Not verified live (honest gaps)
- `remove_member` with the email confirmation word was not run live (only the member's refusal was).
- The injection check (a customer name that is an instruction) was covered by `test/worker/security.test.ts`, not repeated by hand in the clients.
- The ChatGPT confirmation form itself was not tried (only the audit log read), so ChatGPT's elicitation or two-call fallback is untested.
- Real Workers Logs output.
- Expired and other-audience tokens (see SECURITY.md gaps).
