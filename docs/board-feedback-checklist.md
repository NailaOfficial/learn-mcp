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

## Added 6 Dec from two more graded candidates (880 and 910) and the 5 to 6 Dec announcements

Junaid (880) and Zeeshan (910) lost marks as follows. Each line is a check for this project.

- **Every deployed URL must still answer on the day of grading (Junaid, fail rule).** He deleted Workers of steps 4 to 12 to fit the free plan, and the rubric treats an unreachable URL as a fail. Never delete a step's Worker, D1, KV, queue or Workflow. Naila is on Workers Paid. If anything must go, say in that step's NOTES.md how a grader can verify it.
- **One Neon branch per step (Junaid: steps 7 to 20 shared branches).** Keep `step-NN` branches; from step 14 a second Neon project (free plan: 10 branches per project). Record each branch name in NOTES.md.
- **"In my words" and reflections are written by Naila first (Junaid).** The commit log showed Claude drafted them first. Claude asks questions and reviews afterwards; it never drafts the reflection or "In my words" text. Reflections are also expanded: what was hard and how she got past it, and what she will learn next on her own.
- **Real client for the capstone (Junaid, Maryam, Zeeshan, Wania got it right).** One real person or classmate runs the acceptance tests and gives feedback; their words go in CLIENT.md. Do not leave CLIENT.md as the template (Zeeshan lost 60 for this).
- **Capstone completeness (Zeeshan, -60):** CLIENT.md filled with discovery notes, client feedback and acceptance tests; real evaluation results (no placeholders); the "Sell the work, not the software" paragraph; step 21 `claude.png` and `chatgpt.png`. Below 14 of 20 on the capstone the submission is returned as incomplete.
- **Reflections in steps 18 to 21 (Zeeshan, -15):** every step has its three lines, including the last four.
- **Tag hygiene (Zeeshan, -15):** `step-NN-done` must point to the commit that finishes step NN (his step-19-done pointed at step 20). Before the form, run a tag audit: for each tag, `git log -1 --format=%H step-NN-done` and check that the commit touches that step's folder and is not later than the next step's first commit. No re-tag beyond the one existing `step-12-done-v2`.
- **Compatibility date and `nodejs_compat` (Zeeshan, Wania, Maryam):** no `nodejs_compat`; date = creation day in UTC. Steps 7 to 10 are the known exception, see the cleanup pass.
- **Screenshots (all):** every step has its own `claude.png` and `chatgpt.png`, different in every step, showing the step's own tools and widgets. No image reused.
- **Defences (Wania, -50 for none):** all six plus the capstone demo are linked in each milestone step's NOTES.md (YouTube). Naila records them herself in her own voice.
- **Evaluations (Wania, Maryam):** automated eval through the Claude API's MCP connector (not Claude Code print mode); the manual pass typed by Naila herself in Claude Desktop and ChatGPT (step 21 too, not claude.ai only). Claude must never type the manual-pass prompts into a client.
- **Step 20 on a fresh database (Maryam):** all tests pass; update tests when a tool starts asking for confirmation; carry the step 21 fixes (closed-socket error) back to step 20.
- **Honest gaps in NOTES.md (praised by every Board letter):** state what was not done or only tested by automated tests (for example removal and demotion mid-run in step 13).
- **Do not push to `panaversity/learn-mcp`.** The Board told Junaid to push README improvements to upstream main because he had write access. Naila does not; AGENTS.md says never. Improvement ideas go in an issue.

### Dates and sessions from the announcements

- The hackathon closes Sunday 13 Dec 2026 11:59 PM PKT. Steps 1 to 21 are graded; steps 22 to 24 are optional and not judged.
- Mentor sessions (PKT): 7 Dec steps 00 to 04; 8 Dec steps 05 to 12; 9 Dec steps 13 to 16; 10 Dec steps 17 to 20; 11 Dec steps 21 to 23; 12 Dec onsite MCQ practice. These are class timings, not Naila's own schedule (hers is in HANDOFF.md).
- The bootcamp was updated 5 Dec (practice questions, steps 22 to 24). The private repo already has the updated AGENTS.md. Before the public fork move, sync with upstream (`git fetch upstream`) and keep the bootcamp's version of any bootcamp-owned file; Naila's notes stay in NOTES.md.
- The student guide (docs/student-guide.md) maps 15 classes to the steps; the 13-in-6 plan is only the teachers' pacing for the GAIC group.
