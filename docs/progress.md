# Progress (learner file)

Last updated: 2026-11-27, by Claude in a cloud session for Naila Ameer.

## Upstream

`panaversity/learn-mcp` @ `b1b506f2f9e641e0e3d534888f760e8f0754e9f5`, reviewed 2026-11-27.

## Git state

- Fork `NailaOfficial/learn-mcp` created by Naila on 2026-11-27 and verified: owner `NailaOfficial` (id 187413879), `fork: true`, parent `panaversity/learn-mcp`, public, default branch `main`.
- `origin` = the fork, `upstream` = `panaversity/learn-mcp`. Step 01 code and these docs are pushed to `main`. No tags yet.

## Done and verified

- Step 01: deployed at https://learn-mcp-step-01.naila-mcp.workers.dev/mcp, works in claude.ai and ChatGPT, screenshots committed. Tagged `step-01-done` (commit c84c929). Evidence: `step-01-hello-world/VERIFICATION.md`.

- Step 02: deployed at https://learn-mcp-step-02.naila-mcp.workers.dev/mcp (KV NOTES), works in claude.ai and ChatGPT, screenshots committed, tagged `step-02-done` (df667fe).

## Pending

| Item | Who | Why |
| --- | --- | --- |
| Step 00 answers in `step-00-readiness-check/NOTES.md`; commit, tag `step-00-done`, push | Naila | It is her self-test |
| Confirm the form's later pages (fork URL, step, live URL fields) | Naila | Only the first page was readable from the cloud session; see docs/submission-prep.md |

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

Start step 03 (Resources and Prompts): read its README in full, copy step 02 into `step-03-resources-and-prompts/` (reuse the NOTES namespace or create a new one), build, test, then Naila deploys.
