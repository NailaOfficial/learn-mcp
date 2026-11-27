# Progress (learner file)

Last updated: 2026-11-27, by Claude in a cloud session for Naila Ameer.

## Upstream

`panaversity/learn-mcp` @ `b1b506f2f9e641e0e3d534888f760e8f0754e9f5`, reviewed 2026-11-27.

## Git state

- Fork `NailaOfficial/learn-mcp`: **does not exist yet** (checked 2026-11-27 via the connected GitHub account `NailaOfficial`, id 187413879). Claude cannot create forks through its GitHub access, so Naila clicks **Fork**.
- Work so far lives in a cloud workspace clone of upstream, uncommitted. Once the fork exists it is pushed there.

## Done and verified

- Step 01 code: type check passes, 8 Workers-runtime tests pass (including 20 concurrent `greet` calls), MCP Inspector CLI lists both tools and calls them. Local only. Evidence: `step-01-hello-world/VERIFICATION.md`.

## Pending

| Item | Who | Why |
| --- | --- | --- |
| Create the fork | Naila | Claude's GitHub access can't fork |
| Step 00 answers in `step-00-readiness-check/NOTES.md`; commit, tag `step-00-done`, push | Naila | It is her self-test |
| `npx wrangler login`, then `npm run deploy` in `step-01-hello-world` | Naila | Needs her Cloudflare account in a browser |
| Connect `/mcp` in Claude and ChatGPT; save `claude.png`, `chatgpt.png` | Naila | Her accounts |
| Put the live URL at the top of `step-01-hello-world/NOTES.md`; tag `step-01-done` | Claude or Naila | After the three items above |
| Open the submission form and record its fields | Claude | Web access needed Naila's approval |

## Commands

```bash
cd step-01-hello-world
npm install
npm run typecheck
npm test
npm run dev      # http://localhost:8787/mcp
npm run deploy   # after npx wrangler login
```

## Next exact action

Push this work to `NailaOfficial/learn-mcp` as soon as the fork exists, then deploy step 01 from Naila's computer.
