import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb } from "../../src/db";
import {
  APPROVAL_EVENT, PAGE_LINES, REASONS, WorkflowProblem, approveReport, realDeps, reportStatus, runReport, startReport,
  type Approval, type ReportParams, type ReportDeps, type StepConfig, type StepLike,
} from "../../src/reports";
import type { TenantContext } from "../../src/tenant";
import { seedCompany, setPlan } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Step 13: the sales report as a Workflow. The run's code is called with a
 * stand-in for the engine's `step`, so each test decides what the engine does:
 * which steps are retried, whether an approval arrives, and who is still a
 * member when each step runs. Authority tests: removal and demotion.
 */
type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const db = () => getDb("HYPERDRIVE");
const YEAR = 2026;

function ctxOf(c: Connection, role: "admin" | "member" = "admin"): TenantContext {
  return { userId: c.userId, orgId: c.orgId, role, clientId: "test", scopes: ["sales"], tier: "shared", dbBinding: "HYPERDRIVE", requestId: crypto.randomUUID() };
}

type Fake = StepLike & { names: string[]; attempts: Record<string, number> };
/** An engine stand-in: runs each step, retries a throwing step up to its limit, and answers the approval wait as told. */
function fakeStep(opts: { approval?: () => unknown; timeout?: boolean; hang?: boolean; beforeStep?: (name: string) => Promise<void>; failStep?: (name: string, attempt: number) => boolean } = {}): Fake {
  const names: string[] = [];
  const attempts: Record<string, number> = {};
  return {
    names,
    attempts,
    async do<T>(name: string, config: StepConfig, fn: () => Promise<T>): Promise<T> {
      names.push(name);
      await opts.beforeStep?.(name);
      const limit = (config.retries?.limit ?? 0) + 1;
      for (let i = 1; ; i++) {
        attempts[name] = i;
        try {
          if (opts.failStep?.(name, i)) throw Object.assign(new Error("boom"), { code: "57P01" });
          return await fn();
        } catch (e) {
          if (i >= limit) throw e;
        }
      }
    },
    async waitForEvent(name: string) {
      names.push(name);
      await opts.beforeStep?.(name);
      if (opts.hang) return new Promise<never>(() => {}); // asleep, as the engine would leave it
      if (opts.timeout || !opts.approval) throw new Error("timed out");
      return { payload: opts.approval() };
    },
  };
}

async function newRun(opts: { seed?: boolean } = {}) {
  const admin = await connect(unique("reporter"));
  await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
  if (opts.seed !== false) await seedCompany(admin.orgId);
  const params: ReportParams = { envelope: { orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID() }, year: YEAR };
  let started: ReportParams | undefined;
  const run = await startReport(ctxOf(admin), db(), YEAR, async (_id, p) => void (started = p));
  expect(started?.year).toBe(YEAR);
  return { admin, params, runId: run.runId };
}
/** Runs a report up to the approval wait and leaves it asleep there (the promise is never awaited). */
async function runUntilWaiting(admin: Connection, runId: string, params: ReportParams) {
  void runReport(fakeStep({ hang: true }), runId, params, realDeps);
  for (let i = 0; i < 200; i++) {
    if ((await row(admin, runId)).status === "waiting_approval") return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the run never reached the approval wait");
}
const row = async (admin: Connection, runId: string) => (await reportStatus(db(), admin.orgId, runId))[0]!;
const approvalOf = (c: Connection, orgId: string): Approval => ({ approverId: c.userId, orgId, requestId: crypto.randomUUID() });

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

async function callTool(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}

describe("a full run", () => {
  it("counts, reads every page, saves, waits, and publishes after an admin approves", async () => {
    const { admin, params, runId } = await newRun();
    const step = fakeStep({ approval: () => approvalOf(admin, admin.orgId) });
    expect(await runReport(step, runId, params, realDeps)).toBe("published");
    expect(step.names[0]).toBe("begin");
    expect(step.names).toContain("count-orders");
    expect(step.names.filter((n) => n.startsWith("read-page-")).length).toBeGreaterThanOrEqual(1);
    expect(step.names.slice(-2)).toEqual(["wait-for-approval", "publish"]);
    const r = await row(admin, runId);
    expect(r).toMatchObject({ status: "published", approved_by: admin.userId, reason: null });
    expect(r.published_at).not.toBeNull();
    expect(r.summary?.months).toHaveLength(11); // 2026-01 .. 2026-11 in the demo data
    expect(r.summary?.revenue).toBeGreaterThan(0);
  });

  it("the page totals add up to the whole year: paging loses and repeats nothing", async () => {
    const { admin, params, runId } = await newRun();
    await runUntilWaiting(admin, runId, params);
    const r = await row(admin, runId);
    expect(r.status).toBe("waiting_approval");
    expect(r.pages_total).toBe(Math.ceil(r.summary!.lines / PAGE_LINES));
    expect(r.pages_done).toBe(r.pages_total);
    const byMonth = r.summary!.months.reduce((s, m) => s + m.units, 0);
    expect(byMonth).toBe(r.summary!.units);
    const lines = await db().forTenant(admin.orgId, "read", (tx) =>
      tx.query<{ n: number; u: number }>(`SELECT count(*)::int AS n, sum(i.quantity)::int AS u FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id WHERE o.order_date >= '2026-01-01' AND o.order_date < '2027-01-01'`, []),
    );
    expect(r.summary!.lines).toBe(lines[0]!.n);
    expect(r.summary!.units).toBe(lines[0]!.u);
  });

  it("a company with no sales in the year gets an empty report, not an error", async () => {
    const { admin, params, runId } = await newRun({ seed: false });
    expect(await runReport(fakeStep({ approval: () => approvalOf(admin, admin.orgId) }), runId, params, realDeps)).toBe("published");
    expect(await row(admin, runId)).toMatchObject({ status: "published", pages_total: 0 });
  });
});

describe("retries and replay", () => {
  it("a step that fails twice is retried and the run still finishes, with one saved report", async () => {
    const { admin, params, runId } = await newRun();
    const step = fakeStep({ approval: () => approvalOf(admin, admin.orgId), failStep: (n, attempt) => n === "read-page-1" && attempt <= 2 });
    expect(await runReport(step, runId, params, realDeps)).toBe("published");
    expect(step.attempts["read-page-1"]).toBe(3);
    expect(await row(admin, runId)).toMatchObject({ status: "published" });
  });

  it("a step that keeps failing: the run is recorded as failed, with only the error code, and the error is thrown for the engine", async () => {
    const { admin, params, runId } = await newRun();
    const step = fakeStep({ failStep: (n) => n === "count-orders" });
    await expect(runReport(step, runId, params, realDeps)).rejects.toThrow("boom");
    expect(step.attempts["count-orders"]).toBe(4); // 1 + 3 retries
    const r = await row(admin, runId);
    expect(r.status).toBe("failed");
    expect(r.reason).toContain("57P01");
    expect(r.reason).not.toContain("boom");
  });

  it("running the whole thing again (a replay after a restart) changes nothing: still one published report, same first approver and time", async () => {
    const { admin, params, runId } = await newRun();
    const a = await runReport(fakeStep({ approval: () => approvalOf(admin, admin.orgId) }), runId, params, realDeps);
    const first = await row(admin, runId);
    const second = await addMember(admin.orgId, "admin");
    const b = await runReport(fakeStep({ approval: () => approvalOf(second, admin.orgId) }), runId, params, realDeps);
    expect([a, b]).toEqual(["published", "published"]);
    const again = await row(admin, runId);
    expect(again.approved_by).toBe(first.approved_by);
    expect(again.published_at).toBe(first.published_at);
  });

  it("a finished run is never pulled back to 'running' by a late progress write", async () => {
    const { admin, params, runId } = await newRun();
    await runReport(fakeStep({ approval: () => approvalOf(admin, admin.orgId) }), runId, params, realDeps);
    await runReport(fakeStep({ hang: true }).constructor === Object ? fakeStep({ timeout: true }) : fakeStep({ timeout: true }), runId, params, realDeps); // an old attempt replays; its late writes must not undo the result
    expect((await row(admin, runId)).status).toBe("published");
  });
});

describe("authority at run time (removal and demotion)", () => {
  it("the starter is removed from the company while the pages are being read: the report is not saved", async () => {
    const starter = await connect(unique("starter"));
    await setPlan(starter.orgId, "business"); // step 20: reports need a paid plan
    await seedCompany(starter.orgId);
    const boss = starter; // the starter is the company's admin; remove after page 1
    const params: ReportParams = { envelope: { orgId: starter.orgId, userId: starter.userId, requestId: crypto.randomUUID() }, year: YEAR };
    const run = await startReport(ctxOf(starter), db(), YEAR, async () => {});
    const step = fakeStep({
      approval: () => approvalOf(boss, starter.orgId),
      beforeStep: async (name) => { if (name === "save-report") await remove(starter.userId, starter.orgId); },
    });
    expect(await runReport(step, run.runId, params, realDeps)).toBe("refused");
    const r = await row(starter, run.runId);
    expect(r).toMatchObject({ status: "refused", reason: REASONS.starterGone, summary: null });
    expect(step.names).not.toContain("wait-for-approval");
  });

  it("the starter is removed before the run even begins: nothing is read", async () => {
    const { admin, params, runId } = await newRun();
    await remove(admin.userId, admin.orgId);
    const step = fakeStep({});
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(step.names).toEqual(["begin"]);
  });

  it("the approver is demoted to member between the approval and the publish: the report is NOT published", async () => {
    const { admin, params, runId } = await newRun();
    const approver = await addMember(admin.orgId, "admin");
    const step = fakeStep({
      approval: () => approvalOf(approver, admin.orgId),
      beforeStep: async (name) => { if (name === "publish") await setRole(approver.userId, admin.orgId, "member"); },
    });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    const r = await row(admin, runId);
    expect(r).toMatchObject({ status: "refused", reason: REASONS.approverNotAdmin, approved_by: null, published_at: null });
  });

  it("the approver is removed from the company between the approval and the publish: the report is NOT published", async () => {
    const { admin, params, runId } = await newRun();
    const approver = await addMember(admin.orgId, "admin");
    const step = fakeStep({
      approval: () => approvalOf(approver, admin.orgId),
      beforeStep: async (name) => { if (name === "publish") await remove(approver.userId, admin.orgId); },
    });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.approverNotAdmin });
  });

  it("the starter is removed while the run waits for approval: an admin's approval does not publish it", async () => {
    const { admin, params, runId } = await newRun();
    const starter = admin;
    const approver = await addMember(admin.orgId, "admin");
    const step = fakeStep({
      approval: () => approvalOf(approver, admin.orgId),
      beforeStep: async (name) => { if (name === "publish") await remove(starter.userId, admin.orgId); },
    });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.starterGone, published_at: null });
  });

  it("an approval that names another company is refused, even from a real admin of that other company", async () => {
    const { admin, params, runId } = await newRun();
    const outsider = await connect(unique("outsider")); // admin of their own company
    const step = fakeStep({ approval: () => approvalOf(outsider, outsider.orgId) });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.approverOtherCompany });
    // and one that claims a different org outright:
    const second = await newRun();
    const step2 = fakeStep({ approval: () => approvalOf(second.admin, outsider.orgId) });
    expect(await runReport(step2, second.runId, second.params, realDeps)).toBe("refused");
    expect(await row(second.admin, second.runId)).toMatchObject({ status: "refused", reason: REASONS.approverOtherCompany });
    // an admin of THIS company, who really is one, is the only kind of approver that publishes
    const third = await newRun();
    expect(await runReport(fakeStep({ approval: () => approvalOf(third.admin, third.admin.orgId) }), third.runId, third.params, realDeps)).toBe("published");
  });

  it("an approval from an ordinary member is refused", async () => {
    const { admin, params, runId } = await newRun();
    const member = await addMember(admin.orgId, "member");
    expect(await runReport(fakeStep({ approval: () => approvalOf(member, admin.orgId) }), runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.approverNotAdmin });
  });

  it("step 20: a plan cancelled while the report was being built: nothing is saved, and the run says why", async () => {
    const { admin, params, runId } = await newRun();
    const step = fakeStep({ approval: () => approvalOf(admin, admin.orgId), beforeStep: async (name) => { if (name === "save-report") await setPlan(admin.orgId, "free", 5_000_000_000); } });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.planEnded });
  });

  it("step 20: a plan cancelled while the report waited for approval: it is not published", async () => {
    const { admin, params, runId } = await newRun();
    const step = fakeStep({ approval: () => approvalOf(admin, admin.orgId), beforeStep: async (name) => { if (name === "publish") await setPlan(admin.orgId, "free", 5_000_000_000); } });
    expect(await runReport(step, runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.planEnded });
  });

  it("an approval message that is not understood is refused, not trusted", async () => {
    const { admin, params, runId } = await newRun();
    expect(await runReport(fakeStep({ approval: () => ({ approverId: 42 }) }), runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.badApproval });
  });

  it("nobody approves within the time limit: the run is refused with that reason", async () => {
    const { admin, params, runId } = await newRun();
    expect(await runReport(fakeStep({ timeout: true }), runId, params, realDeps)).toBe("refused");
    expect(await row(admin, runId)).toMatchObject({ status: "refused", reason: REASONS.noApproval });
  });

  it("params without a valid tenant envelope: the run ends and touches nothing", async () => {
    const step = fakeStep({});
    expect(await runReport(step, "run-without-company", { year: 2026 }, realDeps)).toBe("failed");
    expect(step.names).toEqual([]);
  });

  it("every database call of a run goes to the company it was started for (a stand-in that records the company)", async () => {
    const { admin, params, runId } = await newRun();
    const seen = new Set<string>();
    const deps: ReportDeps = { ...realDeps, dbFor: async (orgId) => { seen.add(orgId); return realDeps.dbFor(orgId); } };
    await runReport(fakeStep({ approval: () => approvalOf(admin, admin.orgId) }), runId, params, deps);
    expect([...seen]).toEqual([admin.orgId]);
  });
});

describe("starting and approving (what the tools do)", () => {
  it("a second start for the same year returns the live run instead of a new one", async () => {
    const admin = await connect(unique("twice"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    let created = 0;
    const start = async () => void created++;
    const a = await startReport(ctxOf(admin), db(), YEAR, start);
    const b = await startReport(ctxOf(admin), db(), YEAR, start);
    expect(b).toMatchObject({ runId: a.runId, alreadyRunning: true });
    expect(created).toBe(1);
    const other = await startReport(ctxOf(admin), db(), 2025, start); // another year is a different report
    expect(other.alreadyRunning).toBe(false);
  });

  it("two starts at the same moment still make one run (the database allows one live run per company, year and number of months)", async () => {
    const admin = await connect(unique("race"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const [a, b] = await Promise.all([startReport(ctxOf(admin), db(), YEAR, async () => {}), startReport(ctxOf(admin), db(), YEAR, async () => {})]);
    expect(a.runId).toBe(b.runId);
    const rows = await reportStatus(db(), admin.orgId);
    expect(rows).toHaveLength(1);
  });

  it("when the engine cannot be reached, the run is marked failed and the caller gets a plain message", async () => {
    const admin = await connect(unique("down"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    await expect(startReport(ctxOf(admin), db(), YEAR, async () => { throw new Error("engine down"); })).rejects.toBeInstanceOf(WorkflowProblem);
    const [r] = await reportStatus(db(), admin.orgId);
    expect(r).toMatchObject({ status: "failed" });
    // and a new start is allowed straight away
    expect((await startReport(ctxOf(admin), db(), YEAR, async () => {})).alreadyRunning).toBe(false);
  });

  it("a finished (refused) report does not block a new one for the same year", async () => {
    const { admin, params, runId } = await newRun();
    await runReport(fakeStep({ timeout: true }), runId, params, realDeps);
    const again = await startReport(ctxOf(admin), db(), YEAR, async () => {});
    expect(again).toMatchObject({ alreadyRunning: false });
    expect(again.runId).not.toBe(runId);
  });

  it("approveReport sends the approval only for a run that is waiting, and says why otherwise", async () => {
    const { admin, params, runId } = await newRun();
    const sent: { runId: string; approval: Approval }[] = [];
    const send = async (id: string, approval: Approval) => void sent.push({ runId: id, approval });
    await expect(approveReport(ctxOf(admin), db(), runId, send)).rejects.toThrow(/still being built/); // still 'running'
    await runUntilWaiting(admin, runId, params); // now waiting_approval
    await approveReport(ctxOf(admin), db(), runId, send);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.approval).toMatchObject({ approverId: admin.userId, orgId: admin.orgId });
    await expect(approveReport(ctxOf(admin), db(), "00000000-0000-0000-0000-000000000000", send)).rejects.toThrow(/No report run/);
  });

  it("a failed approval send is a plain message, not a crash", async () => {
    const { admin, params, runId } = await newRun();
    await runUntilWaiting(admin, runId, params);
    await expect(approveReport(ctxOf(admin), db(), runId, async () => { throw new Error("nope"); })).rejects.toBeInstanceOf(WorkflowProblem);
  });
});

describe("tenant isolation", () => {
  it("another company's run ID shows nothing, and cannot be approved", async () => {
    const { admin, params, runId } = await newRun();
    await runUntilWaiting(admin, runId, params);
    const other = await connect(unique("other"));
    await setPlan(other.orgId, "business"); // step 20: reports need a paid plan
    expect(await reportStatus(db(), other.orgId, runId)).toEqual([]);
    await expect(approveReport(ctxOf(other), db(), runId, async () => {})).rejects.toThrow(/No report run/);
    const viaTool = await callTool(other, "get_report_status", { run_id: runId });
    expect(viaTool.result?.isError).toBe(true);
    expect(viaTool.result?.content?.[0]?.text).toMatch(/No report run with that ID/);
    expect(JSON.stringify(viaTool)).not.toContain(admin.orgId);
  });

  it("the database refuses to write or read a run of another company even when the code is wrong (row-level security)", async () => {
    const { admin, runId } = await newRun();
    const other = await connect(unique("rls"));
    await setPlan(other.orgId, "business"); // step 20: reports need a paid plan
    const leaked = await db().forTenant(other.orgId, "read", (tx) => tx.query(`SELECT run_id FROM sales_reports WHERE run_id = $1`, [runId]));
    expect(leaked).toEqual([]);
    const changed = await db().forTenant(other.orgId, "write", (tx) => tx.query(`UPDATE sales_reports SET status = 'published' WHERE run_id = $1 RETURNING run_id`, [runId]));
    expect(changed).toEqual([]);
    expect((await row(admin, runId)).status).toBe("running");
  });

  it("a member cannot approve through the tool", async () => {
    const { admin, params, runId } = await newRun();
    await runUntilWaiting(admin, runId, params);
    const member = await addMember(admin.orgId, "member");
    const asMember = await connect(member.email, { signIn: true, orgId: admin.orgId });
    const res = await callTool(asMember, "approve_report", { run_id: runId });
    expect(res.result?.isError ?? res.error).toBeTruthy();
    expect((await row(admin, runId)).status).toBe("waiting_approval");
  });

  it("the tools are listed, and approve_report is marked as a write", async () => {
    const admin = await connect(unique("lister"));
    await setPlan(admin.orgId, "business"); // step 20: reports need a paid plan
    const res = await mcpRequest(admin.token, "tools/list", {});
    const tools = ((await res.json()) as JsonRpcResponse<{ tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }>).result!.tools;
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(by.start_sales_report).toBeDefined();
    expect(by.get_report_status?.annotations?.readOnlyHint).toBe(true);
    expect(by.approve_report?.annotations?.readOnlyHint).toBe(false);
    expect(APPROVAL_EVENT).toBe("report-approval");
  });
});
