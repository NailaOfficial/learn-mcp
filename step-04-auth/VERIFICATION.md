# Step 04 local verification log

Recorded by Claude in a cloud workspace on 2026-11-28. Local only (`wrangler dev` with local D1 and KV): NOT the deployed server.

## npm run typecheck

exit 0 (wrangler types && tsc: no errors)

## npm test (run three times in a row, same result)

```
 Test Files  2 passed (2)
      Tests  46 passed (46)
```

- `test/mcp.test.ts` (27): the step 02 and 03 tests, now each request carries a real access token from the full OAuth flow (`test/helpers.ts`).
- `test/auth.test.ts` (19): 401 with `resource_metadata` without a token; protected-resource metadata; CIMD advertised with DCR as fallback; made-up token 401; token with an edited `org_id` 401; token without the `notes` scope 403 `insufficient_scope`; personal company with the user as admin; can't connect for a company you're not in; one user can't list, read, delete or attach another's note; smuggled `orgId`/`userId` arguments ignored; KV key layout `org:<orgId>:user:<userId>:note:`; a member gets `Forbidden (403)` from `list_company_members`; a member can't read the admin's notes in the same company; removal gives 403 on the next call; demotion refuses the admin tool on the next call; sign-in rate limit (6th try in a minute gets 429); CSP `frame-ancestors 'none'` and `X-Frame-Options: DENY` on the sign-in page; the CIMD fetcher refuses http, IP and local hosts.

## Discovery (curl against wrangler dev)

- `GET /.well-known/oauth-protected-resource/mcp` → `{"resource":"http://localhost:8787/mcp","authorization_servers":["http://localhost:8787/api/auth"],"bearer_methods_supported":["header"],...,"scopes_supported":["notes"]}`
- `GET /.well-known/oauth-authorization-server/api/auth` → `client_id_metadata_document_supported: true`, `registration_endpoint: .../api/auth/oauth2/register`, `code_challenge_methods_supported` includes `S256`
- `POST /mcp` with no token → `401`, `WWW-Authenticate: Bearer resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/mcp", scope="notes"`
- `POST /api/auth/sign-in/email` with `Origin: https://evil.example` → `403`; with our own origin and a wrong password → `401`

## Full OAuth flow by script (like an MCP client)

register (DCR) 201 → authorize → `/sign-in` → sign-up 200 → `/select-company` → companies `["Alice's company"]` → set-active 200 → continue → `/consent` → consent → callback with `code` → token 200. Token claims: `sub`, `org_id` (the chosen company), `aud` starting with `http://localhost:8787/mcp`, `scope: "openid profile email offline_access notes"`, `iss: http://localhost:8787/api/auth`.

With that token, through the MCP Inspector CLI (`--header "Authorization: Bearer ..."`): `create_note` → `Saved note n_19cb3794201c: "Alice: Karachi Foods" [call].`; `list_notes` → that one note; `list_company_members` → `1 member(s) in your company: - Alice <alice4@example.com> [admin]`.

## The real pages in a browser (headless Chrome, Playwright)

Opened the authorize URL; `/sign-in` → clicked "New here? Create an account", filled name, email, password → `/select-company` showed "Browser Naila's company" → clicked it → `/consent` showed the app's name ("Browser test"), the return domain (`client.example`) and five permissions → Allow → redirected to the callback with a `code` → token with `org_id` and `aud` `http://localhost:8787/mcp`. No JavaScript errors on any page.

## A lesson from local testing

The first local D1 had the migration applied before the `rateLimit` table was added, and Better Auth refused to start ("Database schema mismatch: rateLimit"). Once a migration has run on a database, never edit it; add a new numbered migration. (The production D1 does not exist yet, so the single `0001` file is still safe.)
