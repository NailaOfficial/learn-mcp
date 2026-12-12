import { env } from "cloudflare:workers";
import { span } from "./trace";
import { z } from "zod";
import { getDb, lookupTier, pgCode, type Db } from "./db";
import { lookupRole } from "./identity";
import { jobsGate, planAllowsJobs, reportUnits } from "./billing";
import { InputProblem } from "./orders";
import type { TenantContext, TenantEnvelope } from "./tenant";

/**
 * Durable sales reports with Cloudflare Workflows (step 13).
 *
 * A report is ONE job with ordered steps, a wait for a person, and a status
 * somebody can check. That is what a Workflow is for (a Queue, step 12, is for
 * many independent pieces of work):
 *
 *   begin -> count-orders -> read-page-1 .. read-page-N -> save-report
 *         -> wait-for-approval (days, no CPU) -> publish
 *
 * Every step's result is saved by the Workflow engine. If the Worker crashes or
 * is redeployed, the run resumes after the last finished step; a failed step is
 * retried. Two facts shape every line below:
 *
 *   - A step can run MORE THAN ONCE (a retry, or a crash right after it
 *     finished but before the engine saved it). So every step's writes are
 *     repeatable: each UPDATE sets the same answer again and only moves a run
 *     forward, never back.
 *   - The run lasts long after the request that started it. The person may have
 *     been removed or demoted by then. So the steps that act (save, publish)
 *     ask D1 for the people's roles again, right before they act, and stop with
 *     a clear reason if the right is gone (AGENTS.md, "Authority at run time").
 *
 * The logic lives here, written against a tiny `StepLike`, so tests can drive it
 * with their own step (crashes, retries, an approval that never comes). The
 * Workflow class in report-workflow.ts just passes the real step in.
 */

export const PAGE_LINES = 200;
export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_TIMEOUT = "7 days";
/** Step 14: a report covering more than a year of orders waits for its starter to confirm (the task is input_required). */
export const CONFIRM_EVENT = "report-confirmation";
export const CONFIRM_TIMEOUT = "1 day";
export const LARGE_REPORT_MONTHS = 12;

/** Retry a failed step three more times, waiting longer each time. A wrong answer is not retried: the step returns it. */
export const STEP_CONFIG = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;
export type StepConfig = { retries?: { limit: number; delay: string | number; backoff?: "constant" | "linear" | "exponential" }; timeout?: string | number };

/** The two things of the real WorkflowStep that this code uses. */
export interface StepLike {
  do<T>(name: string, config: StepConfig, fn: () => Promise<T>): Promise<T>;
  waitForEvent(name: string, options: { type: string; timeout: string | number }): Promise<{ payload: unknown }>;
}

// ----------------------------------------------------------- what a run carries

/**
 * The Workflow's params: the tenant envelope (company, user who started it,
 * request) and the year. Nothing else, and nothing the model can choose a
 * company or user with.
 */
export const ParamsSchema = z.object({
  envelope: z.object({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(64) }),
  year: z.number().int().min(2000).max(2100),
  /** Months counted back from the end of `year`. Left out by step 13 runs: those cover the calendar year (12). */
  months: z.number().int().min(1).max(36).optional(),
  /** True when the starter already confirmed a large report (the two-call fallback of clients without Tasks). */
  confirmed: z.boolean().optional(),
});
export type ReportParams = { envelope: TenantEnvelope; year: number; months?: number; confirmed?: boolean };

/** What the confirmation event carries. Trusted for nothing: the starter's membership is read again when it arrives. */
export const ConfirmationSchema = z.object({ userId: z.string().min(1).max(64), orgId: z.string().min(1).max(64), confirmed: z.boolean() });
export type Confirmation = z.infer<typeof ConfirmationSchema>;

/** What the approval event carries. Trusted for nothing: the role is read again before publishing. */
export const ApprovalSchema = z.object({ approverId: z.string().min(1).max(64), orgId: z.string().min(1).max(64), requestId: z.string().min(1).max(64) });
export type Approval = z.infer<typeof ApprovalSchema>;

export type ReportStatus = "running" | "waiting_confirmation" | "waiting_approval" | "published" | "refused" | "failed" | "cancelled";
export type Outcome = "published" | "refused" | "failed";

export const REASONS = {
  planEnded: "Stopped: your company's plan no longer includes background reports, so the report was not saved or published.",
  starterGone: "Stopped: the person who started this report is no longer a member of the company, so the report was not saved.",
  approverNotAdmin: "Refused: the person who approved is no longer an admin of the company, so the report was not published.",
  approverOtherCompany: "Refused: the approval did not come from this company, so the report was not published.",
  noApproval: "Refused: nobody approved the report within 7 days, so it was not published.",
  confirmerGone: "Cancelled: the person who started this large report is no longer a member of the company, so it was not built.",
  confirmerOther: "Cancelled: the confirmation did not come from the person who started the report, so it was not built.",
  declined: "Cancelled: the large report was not confirmed, so it was not built.",
  noConfirmation: "Cancelled: nobody confirmed the large report within 1 day, so it was not built.",
  badConfirmation: "Cancelled: the confirmation message was not understood, so the report was not built.",
  cancelledByUser: "Cancelled: the task was cancelled, so the report was stopped.",
  badApproval: "Refused: the approval message was not understood, so the report was not published.",
} as const;

// ---------------------------------------------------- the pieces the steps use

/** What a run needs from the outside, so tests can replace it. */
export type ReportDeps = {
  /** The company's database (shared or its own), from the tier router. */
  dbFor(orgId: string): Promise<Db>;
  /** The user's role in the company, read from D1 right now. */
  roleOf(userId: string, orgId: string): Promise<"admin" | "member" | null>;
  /** Step 20: does the company's plan include background reports right now? Read from Neon, never remembered. */
  planAllowsJobs(orgId: string): Promise<boolean>;
};

export const realDeps: ReportDeps = {
  dbFor: async (orgId) => getDb((await lookupTier(orgId)).dbBinding),
  roleOf: (userId, orgId) => lookupRole(env.AUTH_DB, userId, orgId),
  planAllowsJobs: (orgId) => planAllowsJobs(orgId),
};

type Totals = { units: number; cents: number };
/** What one page of order lines adds up to. Small, so a step result stays far below the engine's size limit. */
export type PageTotals = { months: Record<string, Totals>; products: Record<string, Totals>; customers: Record<string, Totals> };
export type Plan = { lines: number; orders: number; cutoff: number; pages: number };

export type ReportSummary = {
  year: number;
  orders: number;
  lines: number;
  units: number;
  revenue: number;
  months: { month: string; units: number; revenue: number }[];
  top_products: { name: string; units: number; revenue: number }[];
  top_customers: { name: string; units: number; revenue: number }[];
};

const add = (into: Record<string, Totals>, key: string, t: Totals) => {
  const cur = (into[key] ??= { units: 0, cents: 0 });
  cur.units += t.units;
  cur.cents += t.cents;
};

/** Order lines of the year, up to the cutoff order, page `page` (1 based). Revenue is summed in whole paisa, so adding pages is exact. */
export async function readPage(db: Db, orgId: string, year: number, cutoff: number, page: number, months = 12): Promise<PageTotals> {
  const rows = await db.forTenant(orgId, "read", (tx) =>
    tx.query<{ month: string; product: string; customer: string; units: number; cents: number }>(
      `WITH page AS (
         SELECT i.order_id, i.product_id, i.quantity, i.unit_price
         FROM order_items i
         JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
         WHERE i.org_id = $1 AND i.order_id <= $3
           AND o.order_date >= (make_date($2::int + 1, 1, 1) - make_interval(months => $6::int))::date AND o.order_date < make_date($2::int + 1, 1, 1)
         ORDER BY i.order_id, i.product_id
         LIMIT $4 OFFSET $5)
       SELECT to_char(o.order_date, 'YYYY-MM') AS month, p.name AS product, c.name AS customer,
              sum(pg.quantity)::float8 AS units, round(sum(pg.quantity * pg.unit_price) * 100)::float8 AS cents
       FROM page pg
       JOIN orders o ON o.org_id = $1 AND o.order_id = pg.order_id
       JOIN products p ON p.org_id = $1 AND p.product_id = pg.product_id
       JOIN customers c ON c.org_id = $1 AND c.customer_id = o.customer_id
       GROUP BY 1, 2, 3`,
      [orgId, year, cutoff, PAGE_LINES, (page - 1) * PAGE_LINES, months],
    ),
  );
  const out: PageTotals = { months: {}, products: {}, customers: {} };
  for (const r of rows) {
    const t = { units: Number(r.units), cents: Number(r.cents) };
    add(out.months, r.month, t);
    add(out.products, r.product, t);
    add(out.customers, r.customer, t);
  }
  return out;
}

/** How many lines the year has, and the newest order at this moment. Pages read only up to that order, so orders added meanwhile can't shift a page. */
export async function countLines(db: Db, orgId: string, year: number, months = 12): Promise<Plan> {
  const [row] = await db.forTenant(orgId, "read", (tx) =>
    tx.query<{ lines: number; orders: number; cutoff: number }>(
      `SELECT count(*)::int AS lines, count(DISTINCT i.order_id)::int AS orders, coalesce(max(i.order_id), 0)::int AS cutoff
       FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
       WHERE i.org_id = $1 AND o.order_date >= (make_date($2::int + 1, 1, 1) - make_interval(months => $3::int))::date AND o.order_date < make_date($2::int + 1, 1, 1)`,
      [orgId, year, months],
    ),
  );
  const lines = row?.lines ?? 0;
  return { lines, orders: row?.orders ?? 0, cutoff: row?.cutoff ?? 0, pages: Math.ceil(lines / PAGE_LINES) };
}

/** Adds the pages up. A pure function of the saved page results, so a resumed run computes the same summary. */
export function buildSummary(year: number, plan: Plan, pages: PageTotals[]): ReportSummary {
  const months: Record<string, Totals> = {};
  const products: Record<string, Totals> = {};
  const customers: Record<string, Totals> = {};
  for (const p of pages) {
    for (const [k, t] of Object.entries(p.months)) add(months, k, t);
    for (const [k, t] of Object.entries(p.products)) add(products, k, t);
    for (const [k, t] of Object.entries(p.customers)) add(customers, k, t);
  }
  const money = (c: number) => Math.round(c) / 100;
  const top = (m: Record<string, Totals>) =>
    Object.entries(m)
      .map(([name, t]) => ({ name, units: t.units, revenue: money(t.cents) }))
      .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))
      .slice(0, 5);
  const all = Object.values(months);
  return {
    year,
    orders: plan.orders,
    lines: plan.lines,
    units: all.reduce((s, t) => s + t.units, 0),
    revenue: money(all.reduce((s, t) => s + t.cents, 0)),
    months: Object.entries(months)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, t]) => ({ month, units: t.units, revenue: money(t.cents) })),
    top_products: top(products),
    top_customers: top(customers),
  };
}

// ------------------------------------------------------ the run row (Neon)

const clip = (s: string) => s.slice(0, 300);

async function progress(db: Db, orgId: string, runId: string, step: string, done: number | null, total: number | null) {
  // Only while running: a finished or refused run is never pulled back.
  await db.forTenant(orgId, "write", (tx) =>
    tx.query(
      `UPDATE sales_reports SET current_step = $3, pages_done = coalesce($4::int, pages_done), pages_total = coalesce($5::int, pages_total), updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status = 'running'`,
      [orgId, runId, step, done, total],
    ),
  );
}

export async function finish(db: Db, orgId: string, runId: string, status: "refused" | "failed" | "cancelled", step: string, reason: string) {
  await db.forTenant(orgId, "write", (tx) =>
    tx.query(
      `UPDATE sales_reports SET status = $3, current_step = $4, reason = $5, updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('running', 'waiting_confirmation', 'waiting_approval')`,
      [orgId, runId, status, step, clip(reason)],
    ),
  );
}

/** The confirmation arrived: back to running. False when the run was cancelled meanwhile, so nothing is resurrected. */
async function resume(db: Db, orgId: string, runId: string): Promise<boolean> {
  const rows = await db.forTenant(orgId, "write", (tx) =>
    tx.query<{ run_id: string }>(
      `UPDATE sales_reports SET status = 'running', current_step = 'confirmed, counting the order lines', updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('running', 'waiting_confirmation') RETURNING run_id`,
      [orgId, runId],
    ),
  );
  return rows.length > 0;
}

async function saveSummary(db: Db, orgId: string, runId: string, summary: ReportSummary) {
  await db.forTenant(orgId, "write", (tx) =>
    tx.query(
      `UPDATE sales_reports SET summary = $3::jsonb, status = 'waiting_approval', current_step = 'waiting for an admin to approve', updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('running', 'waiting_approval')`,
      [orgId, runId, JSON.stringify(summary)],
    ),
  );
}

async function publish(db: Db, orgId: string, runId: string, approverId: string) {
  // published_at and approved_by keep their first value, so a repeat changes nothing.
  await db.forTenant(orgId, "write", (tx) =>
    tx.query(
      `UPDATE sales_reports SET status = 'published', current_step = 'published', approved_by = coalesce(approved_by, $3),
                                published_at = coalesce(published_at, now()), updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('waiting_approval', 'published')`,
      [orgId, runId, approverId],
    ),
  );
}

// -------------------------------------------------------------- the run itself

/**
 * The whole report, as steps. `runId` is the Workflow instance ID. Returns how
 * it ended; the run row in Neon says why. Errors that survive the retries
 * are recorded as "failed" and thrown again, so the engine shows the run as errored.
 */
export async function runReport(step: StepLike, runId: string, raw: unknown, deps: ReportDeps = realDeps): Promise<Outcome> {
  const parsed = ParamsSchema.safeParse(raw);
  if (!parsed.success) {
    // Nothing can be trusted or recorded without a company. Say so in the log and end.
    console.error("report run ended: params are not a valid tenant envelope and year", { runId });
    return "failed";
  }
  const { envelope: who, year } = parsed.data;
  const months = parsed.data.months ?? 12;

  try {
    // 1. The person who started the run must still be a member of the company.
    const begin = await step.do("begin", STEP_CONFIG, async () => {
      const db = await deps.dbFor(who.orgId);
      if ((await deps.roleOf(who.userId, who.orgId)) === null) {
        await finish(db, who.orgId, runId, "refused", "stopped", REASONS.starterGone);
        return { ok: false };
      }
      await progress(db, who.orgId, runId, "counting the year's order lines", 0, null);
      return { ok: true };
    });
    if (!begin.ok) return "refused";

    // 1b. (Step 14.) A report of more than a year is big, so the task is input_required and this run
    //     waits for the person who started it to confirm. The row was already marked waiting_confirmation
    //     when the run was created, so tasks/get shows the question at once. The answer is trusted for
    //     nothing: it must name this company and this user, and that user must STILL be a member.
    if (months > LARGE_REPORT_MONTHS && !parsed.data.confirmed) {
      let answer: Confirmation;
      try {
        const event = await step.waitForEvent("wait-for-confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT });
        const checked = ConfirmationSchema.safeParse(event.payload);
        if (!checked.success) return await cancel(step, deps, who.orgId, runId, REASONS.badConfirmation);
        answer = checked.data;
      } catch {
        return await cancel(step, deps, who.orgId, runId, REASONS.noConfirmation);
      }
      const go = await step.do("check-confirmation", STEP_CONFIG, async () => {
        const db = await deps.dbFor(who.orgId);
        if (answer.orgId !== who.orgId || answer.userId !== who.userId) {
          await finish(db, who.orgId, runId, "cancelled", "cancelled", REASONS.confirmerOther);
          return { ok: false };
        }
        if ((await deps.roleOf(who.userId, who.orgId)) === null) {
          await finish(db, who.orgId, runId, "cancelled", "cancelled", REASONS.confirmerGone);
          return { ok: false };
        }
        if (!answer.confirmed) {
          await finish(db, who.orgId, runId, "cancelled", "cancelled", REASONS.declined);
          return { ok: false };
        }
        // false means the task was cancelled while this step ran: stop, do not bring it back.
        return { ok: await resume(db, who.orgId, runId) };
      });
      if (!go.ok) return "refused";
    }

    // 2. How big is the year? This also fixes the newest order the pages may read.
    const plan = await step.do("count-orders", STEP_CONFIG, async () => {
      const db = await deps.dbFor(who.orgId);
      const p = await countLines(db, who.orgId, year, months);
      await progress(db, who.orgId, runId, `reading ${p.pages} pages of order lines`, 0, p.pages);
      return p;
    });

    // 3. One step per page. Each saved result is small: a page's totals, not its rows.
    const pages: PageTotals[] = [];
    for (let n = 1; n <= plan.pages; n++) {
      pages.push(
        await step.do(`read-page-${n}`, STEP_CONFIG, async () => {
          const db = await deps.dbFor(who.orgId);
          const totals = await readPage(db, who.orgId, year, plan.cutoff, n, months);
          await progress(db, who.orgId, runId, `read page ${n} of ${plan.pages}`, n, plan.pages);
          return totals;
        }),
      );
    }
    const summary = buildSummary(year, plan, pages);

    // 4. Save the finished report. A write, so the starter's membership is read again first.
    const saved = await step.do("save-report", STEP_CONFIG, async () => {
      const db = await deps.dbFor(who.orgId);
      if ((await deps.roleOf(who.userId, who.orgId)) === null) {
        await finish(db, who.orgId, runId, "refused", "stopped", REASONS.starterGone);
        return { ok: false };
      }
      // Step 20: a cancellation while the report was building stops it here, before anything is saved.
      if (!(await deps.planAllowsJobs(who.orgId))) {
        await finish(db, who.orgId, runId, "refused", "stopped", REASONS.planEnded);
        return { ok: false };
      }
      await saveSummary(db, who.orgId, runId, summary);
      return { ok: true };
    });
    if (!saved.ok) return "refused";

    // 5. Wait for an admin. The run sleeps here for days and uses no CPU.
    let approval: Approval;
    try {
      const event = await step.waitForEvent("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      const checked = ApprovalSchema.safeParse(event.payload);
      if (!checked.success) return await refuse(step, deps, who.orgId, runId, REASONS.badApproval);
      approval = checked.data;
    } catch {
      return await refuse(step, deps, who.orgId, runId, REASONS.noApproval);
    }

    // 6. Publish. The approval is trusted for nothing: the approver must be an admin of THIS company
    //    and the starter a member, as of this moment.
    const published = await step.do("publish", STEP_CONFIG, async () => {
      const db = await deps.dbFor(who.orgId);
      if (approval.orgId !== who.orgId) {
        await finish(db, who.orgId, runId, "refused", "refused", REASONS.approverOtherCompany);
        return { outcome: "refused" as const };
      }
      if ((await deps.roleOf(approval.approverId, who.orgId)) !== "admin") {
        await finish(db, who.orgId, runId, "refused", "refused", REASONS.approverNotAdmin);
        return { outcome: "refused" as const };
      }
      if ((await deps.roleOf(who.userId, who.orgId)) === null) {
        await finish(db, who.orgId, runId, "refused", "refused", REASONS.starterGone);
        return { outcome: "refused" as const };
      }
      if (!(await deps.planAllowsJobs(who.orgId))) {
        await finish(db, who.orgId, runId, "refused", "refused", REASONS.planEnded);
        return { outcome: "refused" as const };
      }
      await publish(db, who.orgId, runId, approval.approverId);
      return { outcome: "published" as const };
    });
    return published.outcome;
  } catch (error) {
    // The retries are used up. Record it so get_report_status can say what happened, then let the engine see the error.
    // Only the database error code is kept, never the message: it can quote data.
    const code = pgCode(error);
    await step.do("mark-failed", STEP_CONFIG, async () => {
      const db = await deps.dbFor(who.orgId);
      await finish(db, who.orgId, runId, "failed", "failed", `A step failed after its retries${code ? ` (database error ${code})` : ""}. Start the report again.`);
    });
    throw error;
  }
}

async function cancel(step: StepLike, deps: ReportDeps, orgId: string, runId: string, reason: string): Promise<Outcome> {
  await step.do("cancel", STEP_CONFIG, async () => finish(await deps.dbFor(orgId), orgId, runId, "cancelled", "cancelled", reason));
  return "refused";
}

async function refuse(step: StepLike, deps: ReportDeps, orgId: string, runId: string, reason: string): Promise<Outcome> {
  await step.do("refuse", STEP_CONFIG, async () => finish(await deps.dbFor(orgId), orgId, runId, "refused", "refused", reason));
  return "refused";
}

// ---------------------------------------------------- the tools' side (a request)

/** A problem starting the Workflow (the engine could not be reached). The report row is marked failed. */
export class WorkflowProblem extends Error {}

export type StartedReport = { runId: string; year: number; alreadyRunning: boolean };

/** Creates the Workflow instance. In production env.SALES_REPORT.create; tests pass their own. */
export type Starter = (runId: string, params: ReportParams) => Promise<void>;
export const startInstance: Starter = async (runId, params) => {
  await span("workflow.create", { "workflow.run": runId }, () => (env as unknown as { SALES_REPORT: Workflow<ReportParams> }).SALES_REPORT.create({ id: runId, params }));
};

/** Sends the approval event to the run. In production instance.sendEvent; tests pass their own. */
export type Approver = (runId: string, approval: Approval) => Promise<void>;

/** Sends the starter's answer to a run waiting for confirmation (step 14). In production instance.sendEvent; tests pass their own. */
export type Confirmer = (runId: string, answer: Confirmation) => Promise<void>;
export const sendConfirmation: Confirmer = async (runId, answer) => {
  const instance = await (env as unknown as { SALES_REPORT: Workflow<ReportParams> }).SALES_REPORT.get(runId);
  await instance.sendEvent({ type: CONFIRM_EVENT, payload: answer });
};

/** Stops the Workflow instance (tasks/cancel). In production instance.terminate; tests pass their own. */
export type Terminator = (runId: string) => Promise<void>;
export const terminateInstance: Terminator = async (runId) => {
  const instance = await (env as unknown as { SALES_REPORT: Workflow<ReportParams> }).SALES_REPORT.get(runId);
  await instance.terminate();
};
export const sendApproval: Approver = async (runId, approval) => {
  const instance = await (env as unknown as { SALES_REPORT: Workflow<ReportParams> }).SALES_REPORT.get(runId);
  await instance.sendEvent({ type: APPROVAL_EVENT, payload: approval });
};

/**
 * Starts a report for the caller's company and year and returns at once with
 * the run ID. If a report for that year and the same number of months is already running or waiting, that
 * run is returned instead (a second start would only repeat the work).
 */
export async function startReport(ctx: TenantContext, db: Db, year: number, start: Starter = startInstance, opts: { months?: number; confirmed?: boolean } = {}): Promise<StartedReport> {
  const months = opts.months ?? 12;
  const large = months > LARGE_REPORT_MONTHS && !opts.confirmed;
  const live = async () =>
    (await db.forTenant(ctx.orgId, "read", (tx) =>
      tx.query<{ run_id: string }>(`SELECT run_id FROM sales_reports WHERE org_id = $1 AND report_year = $2 AND report_months = $3 AND status IN ('running', 'waiting_confirmation', 'waiting_approval')`, [ctx.orgId, year, months]),
    ))[0]?.run_id;

  const existing = await live();
  if (existing) return { runId: existing, year, alreadyRunning: true };

  // Step 20: the plan must include reports and have room for this one (25 units a month covered). Used up here, exactly.
  const refused = await jobsGate(ctx, reportUnits(months));
  if (refused) throw new WorkflowProblem(refused);

  const runId = crypto.randomUUID();
  try {
    // A large report is created already waiting for its confirmation, so the first tasks/get says input_required.
    await db.forTenant(ctx.orgId, "write", (tx) =>
      tx.query(
        `INSERT INTO sales_reports (run_id, org_id, started_by, request_id, report_year, report_months, status, current_step)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [runId, ctx.orgId, ctx.userId, ctx.requestId, year, months, large ? "waiting_confirmation" : "running", large ? "waiting for you to confirm a large report" : "starting"],
      ),
    );
  } catch (error) {
    // Two starts at the same moment: the database allows one live run per company, year and number of months.
    if (pgCode(error) === "23505") {
      const winner = await live();
      if (winner) return { runId: winner, year, alreadyRunning: true };
    }
    throw error;
  }

  try {
    await start(runId, { envelope: { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId }, year, ...(months !== 12 ? { months } : {}), ...(opts.confirmed ? { confirmed: true } : {}) });
  } catch (error) {
    console.error("workflow start failed", { runId, orgId: ctx.orgId, name: (error as Error).name });
    await finish(db, ctx.orgId, runId, "failed", "failed", "The report could not be started just now. Try again in a moment.");
    throw new WorkflowProblem("The report could not be started just now, so nothing was done. Try again in a moment.");
  }
  return { runId, year, alreadyRunning: false };
}

export type ReportRun = {
  run_id: string;
  year: number;
  /** How many months the report was asked to cover (12 is the calendar year). */
  months: number;
  status: ReportStatus;
  current_step: string;
  pages_done: number;
  pages_total: number | null;
  reason: string | null;
  approved_by: string | null;
  published_at: string | null;
  started_at: string;
  summary: ReportSummary | null;
};

/** One run of the caller's company, or the latest few. Another company's run ID finds nothing (RLS and the org_id filter). */
export async function reportStatus(db: Db, orgId: string, runId?: string): Promise<ReportRun[]> {
  const rows = await db.forTenant(orgId, "read", (tx) =>
    tx.query<Omit<ReportRun, "year" | "months" | "started_at"> & { report_year: number; report_months: number; created_at: string | Date }>(
      `SELECT run_id, report_year, report_months, status, current_step, pages_done, pages_total, reason, approved_by, published_at, created_at, summary
       FROM sales_reports WHERE org_id = $1 AND ($2::text IS NULL OR run_id = $2)
       ORDER BY created_at DESC LIMIT 5`,
      [orgId, runId ?? null],
    ),
  );
  return rows.map(({ report_year, report_months, created_at, published_at, ...r }) => ({
    ...r,
    year: report_year,
    months: report_months,
    started_at: new Date(created_at).toISOString(),
    published_at: published_at ? new Date(published_at).toISOString() : null,
  }));
}

/**
 * Sends an admin's approval to a run that is waiting for one. The caller must
 * already be an admin (the tool checks); the Workflow checks it again when it
 * publishes. A run that is not waiting gets a plain explanation.
 */
export async function approveReport(ctx: TenantContext, db: Db, runId: string, send: Approver = sendApproval): Promise<ReportRun> {
  const [run] = await reportStatus(db, ctx.orgId, runId);
  if (!run) throw new InputProblem("No report run with that ID was found in your company.");
  if (run.status === "published") throw new InputProblem("That report was already published. Nothing more to do.");
  if (run.status !== "waiting_approval") {
    throw new InputProblem(
      run.status === "running"
        ? `That report is still being built (${run.current_step}). Check get_report_status and approve it when it says waiting_approval.`
        : `That report ended as ${run.status}${run.reason ? `: ${run.reason}` : ""}. Start a new report if you still need one.`,
    );
  }
  try {
    await send(runId, { approverId: ctx.userId, orgId: ctx.orgId, requestId: ctx.requestId });
  } catch (error) {
    console.error("approval send failed", { runId, orgId: ctx.orgId, name: (error as Error).name });
    throw new WorkflowProblem("The approval could not be sent just now. Try again in a moment.");
  }
  return run;
}
