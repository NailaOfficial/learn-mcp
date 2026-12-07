# Step 14 verification (evidence and honest gaps)

Status: code written and tested locally. Nothing is deployed yet and no Cloudflare or Neon resource exists for this step.

## Automated (local, Workers runtime, PGlite)
- Full suite: 16 files, 284 tests pass; `npx tsc` is clean.
- `test/worker/tasks.test.ts` (46 tests) covers:
  - task view mapping for working, input_required, completed, failed, cancelled;
  - 12 versus 18 month window;
  - large report: waits for confirmation, accept, decline, cancel, timeout, malformed answer, wrong confirmer;
  - removal while input_required (run is cancelled, nothing is read), removal seen at tasks/get (run terminated);
  - demotion (admin cancel refused after demotion, allowed again after promotion);
  - cancel terminates the Workflow and a late step cannot resurrect it; cancel on a finished task changes nothing;
  - tenant isolation: another company's get, update and cancel return the same answer as an unknown ID, nothing is sent or stopped;
  - wire: server/discover lists the extension, 401 without token, -32021 without capability, -32602 unknown task, -32020 header mismatch;
  - task creation only for clients that declared the extension; `confirmed` is ignored on that path; write limit applies;
  - the fallback tool refuses more than 12 months until the user has said yes.

## Honest gaps (not yet verified)
- Live behaviour of `step.waitForEvent` when the event is sent before the Workflow reaches the wait (believed buffered, not seen live).
- Whether claude.ai and ChatGPT declare the Tasks extension today; the fallback tool covers clients that do not.
- The fallback `confirmed` flag is a simple two-call fallback; step 16 hardens it with a sealed `requestState`.
- `Mcp-Name` is only checked when the header is present.
- Removal and demotion are proved by automated tests only, not by a live pass.
- The Tasks methods are answered at the HTTP layer because the SDK has no Tasks runtime yet.
