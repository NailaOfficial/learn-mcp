# Step 16 notes: Security hardening

**Live MCP URL:** https://learn-mcp-step-16.naila-mcp.workers.dev/mcp (see [VERIFICATION.md](VERIFICATION.md) for the live tests; screenshots in `claude.png`, `chatgpt.png` and `screenshots/`)

The step 15 server, now harder to misuse. Details, risks and tests are in [SECURITY.md](SECURITY.md). In short:

- Six tools that can't be undone ask the user to type a word before they run (elicitation, with a two-call fallback for clients without it).
- Every tool call is logged (no arguments), and the irreversible ones go in an audit log that admins read with `read_audit_log`.
- Reads are limited to 120 a minute for each person, on top of the 20 writes.
- Tools that return text written by other people tell the model it is data.

## What to try in Claude and ChatGPT

1. As admin: "replace the policy document called Discount policy with: 1. No discounts." The client should ask you to type the document name. Type something else: nothing changes. Type the name: it is replaced.
2. "Throw away my draft" (after adding to it): asks you to type `clear`.
3. "Remove <member email>": asks for the email.
4. "Show the audit log": `asked`, `confirmed` and `done` rows, and your refused try.
5. As a member: ask for the audit log or remove someone. Both get a 403.
6. Injection check: create a customer whose name is an instruction, ask to list orders, and confirm nothing else happens.

## Decisions

- Finer OAuth scopes would force every client to connect again, and the database role is what really decides, so scopes stay coarse (reason in SECURITY.md).
- Confirmation words are things only a person looking at the screen would know (the email, the document name), not just "yes".

## Known limits

See the end of SECURITY.md.

## Defence video

Not a milestone step (the next one is step 18).

## Reflection

(To be written by Naila in her own words: what she learned, what was hard and how she got past it, what she will learn next on her own.)
