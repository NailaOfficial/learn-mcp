import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb } from "../../src/db";
import {
  CONFIRM_EVENT, LARGE_REPORT_MONTHS, REASONS, countLines, realDeps, reportStatus, runReport, startReport,
  type Confirmation, type ReportParams, type StepConfig, type StepLike,
} from "../../src/reports";
import { CONFIRM_KEY, GENERATE_TOOL, answerTask, cancelTask, createReportTask, getTask, toTask, type TaskDeps, type TaskRow } from "../../src/tasks";
import { clientSupportsTasks, handleTasksHttp } from "../../src/tasks-http";
import type { TenantContext } from "../../src/tenant";
import { seedCompany, setPlan } from "./db-seed";
import { connect, mcpRequest, mcpTaskRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Step 14: the sales report as an MCP task. A task handle is the Workflow run's ID.
 * The Workflow logic is driven with a stand-in for the engine's `step` (as in step 13), and
 * the task methods are called directly or through the real Worker. Authority tests:
 * removal and demotion while a task waits for its confirmation (input_required).
 */
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const db = () => getDb("HYPERDRIVE");
const YEAR = 2026;
const LARGE = 18; // months: more than a year, so the task asks for a confirmation first

function ctxOf(c: Connection, role: "admin" | "member" = "admin", orgId: string = c.orgId): TenantContext {
  return { userId: c.userId, orgId, role, clientId: "test", scopes: ["sales"], tier: "shared", dbBinding: "HYPERDRIVE", requestId: crypto.randomUUID() };
}

async function addMember(orgId: string, role: "admin" | "member") {
  const user = await connect(unique("colleague"));
  await setPlan(user.orgId, "business"); // step 20: reports need a paid plan
  await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(crypto.randomUUID(), orgId, user.userId, role, Date.now()).run();
  return user;
}
const setRole = (userId: string, orgId: string, role: string) =>
  env.AUTH_DB.prepare('UPDATE "member" SET "role" = ?3 WHERE "userId" = ?1 AND "organizationId" = ?2').bind(userId, orgId, role).run();
const remove = (userId: string, orgId: string) =>
  env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2').bind(userId, orgId).run();

/** Task deps whose engine calls are recorded instead of sent. Roles are still read from the real D1. */
function fakeDeps() {
  const calls = { terminated: [] as string[], confirmed: [] as { id: string; answer: Confirmation }[], started: [] as { id: string; params: ReportParams }[] };
  const deps: TaskDeps = {
    ...realDeps,
    terminate: async (id) => void calls.terminated.push(id),
    confirm: async (id, answer) => void calls.confirmed.push({ id, answer }),
    start: async (id, params) => void calls.started.push({ id, params }),
  };
  return { deps, calls };
}

type Fake = StepLike & { names: string[] };
/** An engine stand-in that answers the confirmation and approval waits as told. */
function fakeStep(opts: { confirmation?: () => unknown; approvalHangs?: boolean; beforeStep?: (name: string) => Promise<void> } = {}): Fake {
  const names: string[] = [];
  return {
    names,
    async do<T>(name: string, _config: StepConfig, fn: () => Promise<T>): Promise<T> {
      names.push(name);
      await opts.beforeStep?.(name);
      return fn();
    },
    async waitForEvent(name: string) {
      names.push(name);
      await opts.beforeStep?.(name);
      if (name === "wait-for-confirmation") {
        if (!opts.confirmation) throw new Error("timed out");
        return { payload: opts.confirmation() };
      }
      if (opts.approvalHangs) return new Promise<never>(() => {}); // asleep waiting for an admin
      throw new Error("timed out");
    },
  };
}

async function waitFor(check: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting for the condition");
}

/** A large report task for a fresh seeded company, created with a recorded (fake) engine. */
async function largeTask() {
  const admin = await connect(unique("starter"));
  await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
  await seedCompany(admin.orgId);
  const { deps, calls } = fakeDeps();
  const { started, task } = await createReportTask(ctxOf(admin), db(), YEAR, LARGE, deps);
  const params: ReportParams = { envelope: { orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID() }, year: YEAR, months: LARGE };
  return { admin, deps, calls, runId: started.runId, task, params };
}
const yes = (c: Connection, orgId: string = c.orgId): Confirmation => ({ userId: c.userId, orgId, confirmed: true });
const row = async (c: Connection, runId: string) => (await reportStatus(db(), c.orgId, runId))[0]!;

// ------------------------------------------------------------------ the task view

describe("a run row as a task", () => {
  const base: TaskRow = {
    run_id: "11111111-1111-1111-1111-111111111111", report_year: 2026, report_months: 12, started_by: "u1", status: "running",
    current_step: "read page 2 of 5", pages_done: 2, pages_total: 5, reason: null, summary: null, approved_by: null, published_at: null,
    created_at: "2026-12-06T10:00:00Z", updated_at: "2026-12-06T10:00:05Z",
  };
  const summary = { year: 2026, orders: 3, lines: 5, units: 9, revenue: 1500, months: [{ month: "2026-01", units: 9, revenue: 1500 }], top_products: [{ name: "Mouse", units: 9, revenue: 1500 }], top_customers: [{ name: "Quetta Corner", units: 9, revenue: 1500 }] };

  it("running is working, and says how far it is", () => {
    expect(toTask(base)).toMatchObject({ taskId: base.run_id, status: "working", statusMessage: "read page 2 of 5 (page 2 of 5)", ttlMs: null, pollIntervalMs: 2000 });
  });

  it("waiting for the confirmation is input_required, with an elicitation form that has a yes/no field", () => {
    const t = toTask({ ...base, status: "waiting_confirmation", report_months: 18 });
    expect(t.status).toBe("input_required");
    const request = t.inputRequests?.[CONFIRM_KEY] as { method: string; params: { mode: string; message: string; requestedSchema: { properties: Record<string, { type: string }>; required: string[] } } };
    expect(request.method).toBe("elicitation/create");
    expect(request.params.mode).toBe("form");
    expect(request.params.message).toContain("18 months");
    expect(request.params.requestedSchema.properties.confirm?.type).toBe("boolean");
    expect(request.params.requestedSchema.required).toEqual(["confirm"]);
  });

  it("a built report is completed; one waiting for approval says it is NOT published, and a published one says it is", () => {
    const waiting = toTask({ ...base, status: "waiting_approval", summary });
    expect(waiting.status).toBe("completed");
    expect(waiting.result?.structuredContent).toMatchObject({ published: false, awaiting_approval: true });
    expect(waiting.result?.content[0]?.text).toContain("NOT published");
    const done = toTask({ ...base, status: "published", summary });
    expect(done.result?.structuredContent).toMatchObject({ published: true, awaiting_approval: false });
  });

  it("failed carries a JSON-RPC error; cancelled and refused-before-any-numbers are cancelled with the reason", () => {
    expect(toTask({ ...base, status: "failed", reason: "A step failed" })).toMatchObject({ status: "failed", error: { code: -32603, message: "A step failed" } });
    expect(toTask({ ...base, status: "cancelled", reason: REASONS.declined })).toMatchObject({ status: "cancelled", statusMessage: REASONS.declined });
    expect(toTask({ ...base, status: "refused", reason: REASONS.starterGone })).toMatchObject({ status: "cancelled", statusMessage: REASONS.starterGone });
  });
});

describe("the months window", () => {
  it("12 months is the calendar year as before; 18 months reaches back into the year before and reads more lines", async () => {
    const admin = await connect(unique("window"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    await seedCompany(admin.orgId);
    const year = await countLines(db(), admin.orgId, YEAR);
    expect(await countLines(db(), admin.orgId, YEAR, 12)).toEqual(year);
    const longer = await countLines(db(), admin.orgId, YEAR, LARGE);
    expect(longer.lines).toBeGreaterThan(year.lines); // the demo data starts in December 2025
  });
});

// ------------------------------------------------- a large report waits, then goes on

describe("a large report: input_required, then the answer", () => {
  it("the task is created already waiting (input_required) and the run carries the months", async () => {
    const { admin, task, runId, calls } = await largeTask();
    expect(task).toMatchObject({ taskId: runId, status: "input_required" });
    expect(await row(admin, runId)).toMatchObject({ status: "waiting_confirmation" });
    expect(calls.started[0]?.params).toMatchObject({ year: YEAR, months: LARGE });
    expect(LARGE).toBeGreaterThan(LARGE_REPORT_MONTHS);
  });

  it("a normal 12 month report is working at once, with no question", async () => {
    const admin = await connect(unique("normal"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps } = fakeDeps();
    const { task } = await createReportTask(ctxOf(admin), db(), YEAR, 12, deps);
    expect(task.status).toBe("working");
    expect(task.inputRequests).toBeUndefined();
  });

  it("tasks/update with accept sends the starter's confirmation to the run, and the run then builds the report", async () => {
    const { admin, deps, calls, runId, params } = await largeTask();
    expect(await answerTask(ctxOf(admin), db(), runId, { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } }, deps)).toBe(true);
    expect(calls.confirmed).toEqual([{ id: runId, answer: { userId: admin.userId, orgId: admin.orgId, confirmed: true } }]);
    // The engine hands the event to the waiting run:
    const step = fakeStep({ confirmation: () => calls.confirmed[0]!.answer, approvalHangs: true });
    void runReport(step, runId, params, realDeps);
    await waitFor(async () => (await row(admin, runId)).status === "waiting_approval");
    const r = await row(admin, runId);
    expect(r.summary!.lines).toBeGreaterThan(0);
    expect(step.names.indexOf("check-confirmation")).toBeLessThan(step.names.indexOf("count-orders"));
    const t = (await getTask(ctxOf(admin), db(), runId, deps))!;
    expect(t.status).toBe("completed");
    expect(t.result?.structuredContent).toMatchObject({ published: false, awaiting_approval: true, months: LARGE });
  });

  it("decline (or cancel) answers 'no': the run is cancelled and reads nothing", async () => {
    for (const action of ["decline", "cancel"]) {
      const { admin, deps, calls, runId, params } = await largeTask();
      await answerTask(ctxOf(admin), db(), runId, { [CONFIRM_KEY]: { action } }, deps);
      expect(calls.confirmed[0]!.answer.confirmed).toBe(false);
      const step = fakeStep({ confirmation: () => calls.confirmed[0]!.answer });
      await runReport(step, runId, params, realDeps);
      expect(await row(admin, runId)).toMatchObject({ status: "cancelled", reason: REASONS.declined });
      expect(step.names).not.toContain("count-orders");
      expect((await getTask(ctxOf(admin), db(), runId, deps))?.status).toBe("cancelled");
    }
  });

  it("accept with confirm false is also a no", async () => {
    const { admin, deps, calls, runId } = await largeTask();
    await answerTask(ctxOf(admin), db(), runId, { [CONFIRM_KEY]: { action: "accept", content: { confirm: false } } }, deps);
    expect(calls.confirmed[0]!.answer.confirmed).toBe(false);
  });

  it("nobody answers in time: the run is cancelled with a clear reason", async () => {
    const { admin, runId, params } = await largeTask();
    const step = fakeStep({}); // no confirmation: the wait times out
    await runReport(step, runId, params, realDeps);
    expect(await row(admin, runId)).toMatchObject({ status: "cancelled", reason: REASONS.noConfirmation });
    expect(step.names).not.toContain("count-orders");
  });

  it("a confirmation that is not understood cancels the run", async () => {
    const { admin, runId, params } = await largeTask();
    await runReport(fakeStep({ confirmation: () => ({ nonsense: true }) }), runId, params, realDeps);
    expect(await row(admin, runId)).toMatchObject({ status: "cancelled", reason: REASONS.badConfirmation });
  });

  it("a malformed answer is refused as bad input and nothing is sent", async () => {
    const { admin, deps, calls, runId } = await largeTask();
    await expect(answerTask(ctxOf(admin), db(), runId, { wrong: {} }, deps)).rejects.toThrow(/confirm-large-report/);
    await expect(answerTask(ctxOf(admin), db(), runId, { [CONFIRM_KEY]: { action: "maybe" } }, deps)).rejects.toThrow();
    expect(calls.confirmed).toEqual([]);
  });

  it("an answer when nothing is outstanding is acknowledged and ignored", async () => {
    const admin = await connect(unique("quiet"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps, calls } = fakeDeps();
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, deps); // running: no question
    expect(await answerTask(ctxOf(admin), db(), started.runId, { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } }, deps)).toBe(true);
    expect(calls.confirmed).toEqual([]);
  });

  it("only the person who started the task may answer: a colleague, even an admin, is told the task is unknown", async () => {
    const { admin, deps, calls, runId } = await largeTask();
    const colleague = await addMember(admin.orgId, "admin");
    expect(await answerTask(ctxOf(colleague, "admin", admin.orgId), db(), runId, { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } }, deps)).toBe(false);
    expect(calls.confirmed).toEqual([]);
  });

  it("a confirmation that names someone else reaches the run and is refused there too (the run does not trust the sender)", async () => {
    const { admin, runId, params } = await largeTask();
    const colleague = await addMember(admin.orgId, "admin");
    await runReport(fakeStep({ confirmation: () => yes(colleague, admin.orgId) }), runId, params, realDeps);
    expect(await row(admin, runId)).toMatchObject({ status: "cancelled", reason: REASONS.confirmerOther });
  });
});

// ---------------------------------------- authority at run time: removal and demotion

describe("authority at run time (removal and demotion)", () => {
  it("REMOVAL: the starter is removed while the task waits in input_required; their confirmation arrives, and the task is cancelled, not continued", async () => {
    const { admin, runId, params, deps } = await largeTask();
    const colleague = await addMember(admin.orgId, "admin"); // somebody stays to look at the task
    const step = fakeStep({
      confirmation: () => yes(admin), // the answer was already on its way
      beforeStep: async (name) => { if (name === "wait-for-confirmation") await remove(admin.userId, admin.orgId); },
    });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "cancelled", reason: REASONS.confirmerGone, summary: null });
    expect(step.names).not.toContain("count-orders"); // nothing was read
    const t = (await getTask(ctxOf(colleague, "admin", admin.orgId), db(), runId, deps))!;
    expect(t).toMatchObject({ status: "cancelled", statusMessage: REASONS.confirmerGone });
  });

  it("REMOVAL, seen at once: anyone in the company who looks at a task waiting for a removed person finds it cancelled, and its run is stopped", async () => {
    const { admin, runId, deps, calls } = await largeTask();
    const colleague = await addMember(admin.orgId, "member");
    expect((await getTask(ctxOf(colleague, "admin", admin.orgId), db(), runId, deps))?.status).toBe("input_required"); // starter still a member
    await remove(admin.userId, admin.orgId);
    const t = (await getTask(ctxOf(colleague, "admin", admin.orgId), db(), runId, deps))!;
    expect(t).toMatchObject({ status: "cancelled", statusMessage: REASONS.confirmerGone });
    expect(calls.terminated).toEqual([runId]);
    expect(await row(admin, runId)).toMatchObject({ status: "cancelled" });
  });

  it("REMOVAL: a removed person can no longer answer or cancel the task", async () => {
    const { admin, runId, deps, calls } = await largeTask();
    await remove(admin.userId, admin.orgId);
    expect(await answerTask(ctxOf(admin), db(), runId, { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } }, deps)).toBe(false);
    expect(await cancelTask(ctxOf(admin), db(), runId, deps)).toBe(false);
    expect(calls.confirmed).toEqual([]);
    expect(calls.terminated).toEqual([]);
  });

  it("DEMOTION: an admin may cancel a colleague's task, and the next call after being demoted is refused", async () => {
    const owner = await connect(unique("owner"));
    await setPlan(owner.orgId, "business"); // step 20: reports need a paid plan
    await seedCompany(owner.orgId);
    const starter = await addMember(owner.orgId, "member");
    const { deps, calls } = fakeDeps();
    const first = await createReportTask(ctxOf(starter, "member", owner.orgId), db(), YEAR, LARGE, deps);
    const boss = await addMember(owner.orgId, "admin");
    // A plain member who did not start the task may not cancel it:
    const bystander = await addMember(owner.orgId, "member");
    expect(await cancelTask(ctxOf(bystander, "member", owner.orgId), db(), first.started.runId, deps)).toBe(false);
    // The boss's token still says admin after the demotion; only the database knows:
    await setRole(boss.userId, owner.orgId, "member");
    expect(await cancelTask(ctxOf(boss, "admin", owner.orgId), db(), first.started.runId, deps)).toBe(false);
    expect((await getTask(ctxOf(starter, "member", owner.orgId), db(), first.started.runId, deps))?.status).toBe("input_required");
    expect(calls.terminated).toEqual([]);
    // Promoted back, the same call works:
    await setRole(boss.userId, owner.orgId, "admin");
    expect(await cancelTask(ctxOf(boss, "admin", owner.orgId), db(), first.started.runId, deps)).toBe(true);
    expect(calls.terminated).toEqual([first.started.runId]);
    expect((await getTask(ctxOf(starter, "member", owner.orgId), db(), first.started.runId, deps))).toMatchObject({ status: "cancelled", statusMessage: REASONS.cancelledByUser });
  });

  it("DEMOTION: the starter, demoted to member, can still cancel and answer their own task (a member may start reports)", async () => {
    const { admin, runId, deps, calls } = await largeTask();
    await addMember(admin.orgId, "admin"); // someone else keeps the company an admin
    await setRole(admin.userId, admin.orgId, "member");
    expect(await answerTask(ctxOf(admin, "admin"), db(), runId, { [CONFIRM_KEY]: { action: "decline" } }, deps)).toBe(true);
    expect(await cancelTask(ctxOf(admin, "admin"), db(), runId, deps)).toBe(true);
    expect(calls.terminated).toEqual([runId]);
  });
});

// --------------------------------------------------------------------- cancel

describe("tasks/cancel", () => {
  it("terminates the Workflow run and marks the task cancelled; a late step of the run cannot bring it back", async () => {
    const admin = await connect(unique("cancel"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    await seedCompany(admin.orgId);
    const { deps, calls } = fakeDeps();
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, deps);
    expect(await cancelTask(ctxOf(admin), db(), started.runId, deps)).toBe(true);
    expect(calls.terminated).toEqual([started.runId]);
    expect(await row(admin, started.runId)).toMatchObject({ status: "cancelled", reason: REASONS.cancelledByUser });
    // The engine was slow to stop: the run's own steps still execute, and change nothing.
    const params: ReportParams = { envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "r" }, year: YEAR };
    await runReport(fakeStep({ approvalHangs: false }), started.runId, params, realDeps);
    expect(await row(admin, started.runId)).toMatchObject({ status: "cancelled", summary: null });
    expect((await getTask(ctxOf(admin), db(), started.runId, deps))?.status).toBe("cancelled");
  });

  it("a task that is already finished is acknowledged and left alone", async () => {
    const admin = await connect(unique("done"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    await seedCompany(admin.orgId);
    const { deps, calls } = fakeDeps();
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, deps);
    const params: ReportParams = { envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "r" }, year: YEAR };
    void runReport(fakeStep({ approvalHangs: true }), started.runId, params, realDeps);
    await waitFor(async () => (await row(admin, started.runId)).status === "waiting_approval");
    expect(await cancelTask(ctxOf(admin), db(), started.runId, deps)).toBe(true);
    expect(calls.terminated).toEqual([]);
    expect((await row(admin, started.runId)).status).toBe("waiting_approval");
  });

  it("if the engine cannot be reached the task is still cancelled in the database", async () => {
    const admin = await connect(unique("engine"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps } = fakeDeps();
    const broken: TaskDeps = { ...deps, terminate: async () => { throw new Error("engine down"); } };
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, broken);
    expect(await cancelTask(ctxOf(admin), db(), started.runId, broken)).toBe(true);
    expect((await row(admin, started.runId)).status).toBe("cancelled");
  });
});

// ----------------------------------------------------------- tenant isolation

describe("tenant isolation", () => {
  it("another company's task ID is refused by get, update and cancel, and nothing is sent or stopped", async () => {
    const { admin, deps, calls, runId } = await largeTask();
    const other = await connect(unique("other"));
    await setPlan(other.orgId, "business"); // step 20: reports need a paid plan
    expect(await getTask(ctxOf(other), db(), runId, deps)).toBeNull();
    expect(await cancelTask(ctxOf(other), db(), runId, deps)).toBe(false);
    expect(await answerTask(ctxOf(other), db(), runId, { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } }, deps)).toBe(false);
    expect(calls.terminated).toEqual([]);
    expect(calls.confirmed).toEqual([]);
    expect((await row(admin, runId)).status).toBe("waiting_confirmation");
  });

  it("an ID that does not exist gets the same answer as another company's", async () => {
    const admin = await connect(unique("nothing"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps } = fakeDeps();
    expect(await getTask(ctxOf(admin), db(), "00000000-0000-0000-0000-000000000000", deps)).toBeNull();
  });
});

// ------------------------------------------------------------- over the wire

type Rpc = JsonRpcResponse<Record<string, unknown>>;
const json = async (res: Response) => (await res.json()) as Rpc;

describe("the wire: the real Worker", () => {
  it("server/discover advertises the Tasks extension", async () => {
    const admin = await connect(unique("discover"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const body = await json(await mcpRequest(admin.token, "server/discover"));
    const caps = body.result?.capabilities as { extensions?: Record<string, unknown> };
    expect(Object.keys(caps.extensions ?? {})).toContain("io.modelcontextprotocol/tasks");
  });

  it("tasks/get needs a token, like every other call", async () => {
    const res = await mcpTaskRequest(null, "tasks/get", { taskId: "11111111-1111-1111-1111-111111111111" });
    expect(res.status).toBe(401);
  });

  it("a client that did not declare the extension gets error -32021 from tasks/get, update and cancel", async () => {
    const admin = await connect(unique("nocap"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      const res = await json(await mcpTaskRequest(admin.token, method, { taskId: "11111111-1111-1111-1111-111111111111" }, { tasks: false }));
      expect(res.error?.code, method).toBe(-32021);
    }
  });

  it("tasks/get returns the task: resultType complete, the handle, the status and a poll interval", async () => {
    const admin = await connect(unique("get"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, LARGE, fakeDeps().deps);
    const res = await json(await mcpTaskRequest(admin.token, "tasks/get", { taskId: started.runId }));
    expect(res.result).toMatchObject({ resultType: "complete", taskId: started.runId, status: "input_required", ttlMs: null, pollIntervalMs: 2000 });
    expect(Object.keys(res.result!.inputRequests as object)).toEqual([CONFIRM_KEY]);
  });

  it("tasks/get with a task of another company, or an unknown one, is -32602 'unknown task', the same for both", async () => {
    const admin = await connect(unique("owner"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const stranger = await connect(unique("stranger"));
    await setPlan(stranger.orgId, "business"); // step 20: reports need a paid plan
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, fakeDeps().deps);
    const foreign = await json(await mcpTaskRequest(stranger.token, "tasks/get", { taskId: started.runId }));
    const missing = await json(await mcpTaskRequest(stranger.token, "tasks/get", { taskId: "00000000-0000-0000-0000-000000000000" }));
    expect(foreign.error).toEqual(missing.error);
    expect(foreign.error?.code).toBe(-32602);
    expect(JSON.stringify(foreign)).not.toContain(admin.orgId);
  });

  it("tasks/cancel by another company is refused and leaves the task as it was", async () => {
    const admin = await connect(unique("owner"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const stranger = await connect(unique("stranger"));
    await setPlan(stranger.orgId, "business"); // step 20: reports need a paid plan
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, fakeDeps().deps);
    const res = await json(await mcpTaskRequest(stranger.token, "tasks/cancel", { taskId: started.runId }));
    expect(res.error?.code).toBe(-32602);
    expect((await row(admin, started.runId)).status).toBe("running");
  });

  it("tasks/cancel by the starter is acknowledged (empty result, resultType complete)", async () => {
    const admin = await connect(unique("canceller"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, 12, fakeDeps().deps);
    const res = await json(await mcpTaskRequest(admin.token, "tasks/cancel", { taskId: started.runId }));
    expect(res.result).toEqual({ resultType: "complete" });
    expect((await row(admin, started.runId)).status).toBe("cancelled");
  });

  it("the Mcp-Name header must match params.taskId; a bad taskId is invalid params", async () => {
    const admin = await connect(unique("header"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const id = "11111111-1111-1111-1111-111111111111";
    const mismatch = await mcpTaskRequest(admin.token, "tasks/get", { taskId: id }, { mcpName: "22222222-2222-2222-2222-222222222222" });
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as Rpc).error?.code).toBe(-32020);
    const bad = await json(await mcpTaskRequest(admin.token, "tasks/get", { taskId: "x" }, { mcpName: "x" }));
    expect(bad.error?.code).toBe(-32602);
  });

  it("tasks/update with a bad answer is invalid params", async () => {
    const admin = await connect(unique("update"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { started } = await createReportTask(ctxOf(admin), db(), YEAR, LARGE, fakeDeps().deps);
    const res = await json(await mcpTaskRequest(admin.token, "tasks/update", { taskId: started.runId, inputResponses: { nope: 1 } }));
    expect(res.error?.code).toBe(-32602);
  });

  it("tools/list shows generate_sales_report with the year, months, confirmed and confirmation fields", async () => {
    const admin = await connect(unique("lister"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const body = await json(await mcpRequest(admin.token, "tools/list", {}));
    const tool = (body.result!.tools as { name: string; inputSchema: { properties: Record<string, unknown> } }[]).find((t) => t.name === GENERATE_TOOL)!;
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["confirmation_text", "confirmation_token", "confirmed", "months", "year"]);
  });
});

describe("the task-creating call (handleTasksHttp, with a recorded engine)", () => {
  const post = (admin: Connection, args: unknown, tasks: boolean) =>
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 7, method: "tools/call",
        params: { name: GENERATE_TOOL, arguments: args, _meta: { "io.modelcontextprotocol/clientCapabilities": tasks ? { extensions: { "io.modelcontextprotocol/tasks": {} } } : {} } },
      }),
    });

  it("clientSupportsTasks reads only the request's own capabilities", () => {
    expect(clientSupportsTasks({ _meta: { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } } })).toBe(true);
    expect(clientSupportsTasks({ _meta: { "io.modelcontextprotocol/clientCapabilities": {} } })).toBe(false);
    expect(clientSupportsTasks({})).toBe(false);
    expect(clientSupportsTasks(undefined)).toBe(false);
  });

  it("a client with Tasks gets resultType 'task' and the handle at once; the run was started with the months", async () => {
    const admin = await connect(unique("create"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps, calls } = fakeDeps();
    const res = await handleTasksHttp(post(admin, { year: YEAR, months: LARGE }, true), ctxOf(admin), deps);
    const body = (await res!.json()) as Rpc;
    expect(body.id).toBe(7);
    expect(body.result).toMatchObject({ resultType: "task", status: "input_required", ttlMs: null });
    const id = body.result!.taskId as string;
    expect(calls.started).toHaveLength(1);
    expect(calls.started[0]).toMatchObject({ id, params: { year: YEAR, months: LARGE } });
    expect((await row(admin, id)).status).toBe("waiting_confirmation");
  });

  it("the model cannot skip the human: `confirmed: true` is ignored when the client has Tasks, and the task still asks", async () => {
    const admin = await connect(unique("skip"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps, calls } = fakeDeps();
    const res = await handleTasksHttp(post(admin, { year: YEAR, months: LARGE, confirmed: true }, true), ctxOf(admin), deps);
    expect(((await res!.json()) as Rpc).result).toMatchObject({ resultType: "task", status: "input_required" });
    expect(calls.started[0]!.params.confirmed).toBeUndefined();
  });

  it("a client WITHOUT Tasks never gets a task: the call is left to the ordinary tool", async () => {
    const admin = await connect(unique("plain"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps, calls } = fakeDeps();
    expect(await handleTasksHttp(post(admin, { year: YEAR }, false), ctxOf(admin), deps)).toBeUndefined();
    expect(calls.started).toEqual([]);
  });

  it("bad arguments are left to the ordinary tool's validation, and other tools are never touched", async () => {
    const admin = await connect(unique("bad"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps } = fakeDeps();
    expect(await handleTasksHttp(post(admin, { year: "soon" }, true), ctxOf(admin), deps)).toBeUndefined();
    const other = new Request("http://localhost/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_orders", arguments: {} } }) });
    expect(await handleTasksHttp(other, ctxOf(admin), deps)).toBeUndefined();
    expect(await handleTasksHttp(new Request("http://localhost/mcp", { method: "GET" }), ctxOf(admin), deps)).toBeUndefined();
  });

  it("the per-user write limit applies to creating a task too", async () => {
    const admin = await connect(unique("limit"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps } = fakeDeps();
    for (let i = 0; i < 20; i++) await handleTasksHttp(post(admin, { year: 2000 + i }, true), ctxOf(admin), deps);
    const res = await handleTasksHttp(post(admin, { year: 2099 }, true), ctxOf(admin), deps);
    expect(JSON.stringify(await res!.json())).toContain("Rate limit reached");
  });

  it("when the engine cannot be reached the caller gets a plain tool error and no task", async () => {
    const admin = await connect(unique("down"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const { deps } = fakeDeps();
    const down: TaskDeps = { ...deps, start: async () => { throw new Error("engine down"); } };
    const body = (await (await handleTasksHttp(post(admin, { year: YEAR }, true), ctxOf(admin), down))!.json()) as Rpc;
    expect(body.result).toMatchObject({ resultType: "complete", isError: true });
    expect(body.result?.taskId).toBeUndefined();
  });
});

describe("the ordinary tool (clients without Tasks)", () => {
  async function callTool(who: Connection, args: Record<string, unknown>) {
    const res = await mcpRequest(who.token, "tools/call", { name: GENERATE_TOOL, arguments: args }, GENERATE_TOOL);
    return (await res.json()) as JsonRpcResponse<{ isError?: boolean; content?: { text: string }[]; structuredContent?: Record<string, unknown> }>;
  }

  it("a report over 12 months asks the user to type build first, and nothing is started (a bare confirmed true does not skip it)", async () => {
    const admin = await connect(unique("gate"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const res = await callTool(admin, { year: YEAR, months: LARGE, confirmed: true });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toMatch(/Ask the user to type exactly: build/);
    expect(await reportStatus(db(), admin.orgId)).toEqual([]);
  });

  it("startReport with confirmed true skips the Workflow's wait and creates a running run", async () => {
    const admin = await connect(unique("confirmed"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const calls: ReportParams[] = [];
    const run = await startReport(ctxOf(admin), db(), YEAR, async (_id, p) => void calls.push(p), { months: LARGE, confirmed: true });
    expect(calls[0]).toMatchObject({ months: LARGE, confirmed: true });
    expect((await row(admin, run.runId)).status).toBe("running");
  });

  it("a 12 month run waiting for approval does not block an 18 month report for the same year, but the same period returns the same run", async () => {
    const admin = await connect(unique("periods"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const starts: ReportParams[] = [];
    const record = async (_id: string, p: ReportParams) => void starts.push(p);
    const twelve = await startReport(ctxOf(admin), db(), YEAR, record);
    const eighteen = await startReport(ctxOf(admin), db(), YEAR, record, { months: LARGE, confirmed: true });
    expect(eighteen.alreadyRunning).toBe(false);
    expect(eighteen.runId).not.toBe(twelve.runId);
    expect((await startReport(ctxOf(admin), db(), YEAR, record)).runId).toBe(twelve.runId);
    expect((await startReport(ctxOf(admin), db(), YEAR, record, { months: LARGE, confirmed: true })).runId).toBe(eighteen.runId);
    expect(starts).toHaveLength(2);
  });

  it("CONFIRM_EVENT is the name the engine's event uses", () => {
    expect(CONFIRM_EVENT).toBe("report-confirmation");
  });
});
