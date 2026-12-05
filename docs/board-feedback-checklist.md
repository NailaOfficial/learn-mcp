# Board feedback checklist

Written 5 Dec 2026 from the Examination Board's feedback to two other candidates (885 and 905 out of 1000) and from the bootcamp update of 5 Dec. Every line is a mark someone lost, so each is a thing to get right here. Update the status as steps are finished.

## Per step, every step

- NOTES.md in my own words (what I built, why, how to run it), not a build log, plus the three reflection lines: what I learned, what was hard and how I got past it, what I will learn next on my own. Naila writes the reflection lines herself; Claude asks questions, never writes them. Status: steps 1 to 10 still need the three lines.
- The step's 10 practice questions answered by Naila alone in NOTES.md before opening the answers. Not graded.
- Tag once. Do not re-tag. Tag only after live verification (the Board penalised tags repeated up to -v8).
- Own resources per step: Worker, D1, KV, Neon branch, Hyperdrive pair, queues, Workflow. Done through step 10.
- Found 5 Dec: steps 2, 3 and 4 all use one KV namespace (`NOTES`, 365b7d98...). AGENTS.md (Copying a step) wants a new KV for the notes in steps 3 and 4. Fix in the cleanup pass on 11 or 12 Dec together with the compatibility dates (new KV, redeploy, tag moves once).
- Account inventory 5 Dec (from wrangler): Hyperdrive 9 of 10 (free limit), D1 7 of 10, KV 5. Step 11 needs 2 more Hyperdrive configs, so Workers Paid is needed before its deploy. Neon: existing project holds main and step-05 to step-10 (7 of 10); steps 11 to 13 fit; from step 14 a second Neon project.
- Compatibility date = the day the step was created, in UTC; no nodejs_compat flag; TypeScript 7. Steps 11 and later: set the date to the day of creation. Steps 7 to 10 still carry 2026-11-30 (created 12-01, 12-04, 12-04, 12-05): decide on a fix pass on 11 or 12 Dec (needs a redeploy; tags would move).
- Tests pass on a fresh database; when a tool starts asking for confirmation, update the old tests in the same step.
- Zod 4 schemas wrapped in `z.object(...)`; Cloudflare Vitest plugin `@cloudflare/vitest-plugin`. Both already so.
- Keep the Honest gaps section in NOTES.md (the Board praised it).

## Steps 12 to 16: authority at run time (-20 for one candidate)

- Import consumer (12), Workflow (13), tasks (14) and events (15) re-check the user's current membership and role in the database right before each write or send, not the role from when the work started.
- A test for a removal and a test for a demotion partway through a run, in each of steps 12 to 16.
- Step 15 events: the cursor must not compare against a rounded timestamp (the latest event was delivered twice for another candidate). Test: read, then read again, the last event comes once.

## Step 16 and later: confirmations

- HMAC-sealed requestState bound to company, user, tool, arguments, expiry; plus the two-call fallback for clients with no elicitation. Test both paths (ChatGPT may have no elicitation). Close the loophole where the model skips the human.

## Step 17: evaluations (-25 for one candidate, -15 for another)

- Run the automated eval script for real, through the Claude API's MCP connector (needs an Anthropic API key with a small credit; ask Naila before spending).
- The manual pass is run by Naila herself, by hand, in Claude Desktop and ChatGPT, for ALL prompts. Claude must not type the prompts into the clients for her.
- Add ARCHITECTURE.md and the architecture check script (new rule, from step 17).

## Steps 18 to 20

- Staging and production deploy, cross-client pass in Claude Desktop and ChatGPT (also for step 21, not claude.ai only).
- Step 20: Stripe signatures verified; plan changes only after the webhook confirms payment. Keep the step 20 suite passing on a fresh database; carry fixes forward, never leave an earlier step's tests failing.

## Step 21: the capstone

- A real client or a classmate playing one, who writes the acceptance tests (not Naila playing the client). Interview and demo with that person; their words go in CLIENT.md. Decide who by 8 Dec.
- Promise only what the server can really do. If an acceptance test needs email, set up a sending address first or leave it out of the promises.
- Justified extras and reasons for the ones left out, 25 evaluation prompts against the live server, security model, price, "Sell the work" paragraph, demo video (up to 10 minutes).

## Defences and videos (-50 for one candidate: none recorded)

- Six defences (steps 4, 8, 10, 15, 18, 21) and the capstone demo. Each is pass or fail. Unlisted YouTube link in that step's NOTES.md and the latest one in the form.
- Up to 5 minutes each (10 for the capstone). Show it works (under a minute), one tool end to end, one tenant-isolation decision, one change I made to what Claude proposed. Talk, do not read a script.
- Plan: record 4, 8 and 10 early (by 7 Dec), not in the last days.

## Optional, ungraded (hackathon)

- Steps 22 to 24 (exam preparation) are not judged. Do them only after step 21 and the defences are done.
- After step 10, an optional early sitting of the book's Connector sample exam (step 10 README). Never paste exam questions into an AI chat.
