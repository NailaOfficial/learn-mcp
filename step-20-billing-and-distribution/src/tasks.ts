import { z } from "zod";
import type { Db } from "./db";
import { InputProblem } from "./orders";
import {
  LARGE_REPORT_MONTHS, REASONS, finish, realDeps, sendConfirmation, startInstance, startReport, terminateInstance,
  type Confirmer, type ReportDeps, type ReportSummary, type StartedReport, type Starter, type Terminator,
} from "./reports";
import type { TenantContext } from "./tenant";

/**
 * MCP Tasks (step 14), the standard face of the step 13 Workflow.
 *
 * A task handle IS the Workflow instance ID, which is also sales_reports.run_id.
 * Nothing is kept in this Worker's memory: every copy of the stateless Worker
 * answers tasks/get from the run row (and the Workflow behind it), so any copy
 * can answer for any task.
 *
 * Who may do what, checked on EVERY call, never trusted from an earlier one:
 *   tasks/get     anyone in the company that owns the task. A task of another
 *                 company, or one that does not exist, gets the same answer.
 *   tasks/cancel  the person who started it, or a company admin, as of right now.
 *   tasks/update  only the person who started it, and only while still a member.
 * The role is read again from D1 (deps.roleOf) rather than taken from the token,
 * so a removal or a demotion applies to the very next call.
 *
 * The SDK has no Tasks runtime (it only keeps the old vocabulary for interop),
 * so tasks-http.ts answers these methods itself, on the wire the extension
 * (SEP-2663, spec 2026-07-28) describes.
 */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const GENERATE_TOOL = "generate_sales_report";

/** The tool's input, shared by the tool (report-tools.ts) and the task-creating path (tasks-http.ts). */
export const GenerateReportInput = z.object({
  year: z.number().int().min(2000).max(2100).describe("The calendar year the report ends in, for example 2026."),
  months: z
    .number()
    .int()
    .min(1)
    .max(36)
    .default(12)
    .describe("How many months the report covers, counted back from the end of that year. 12 (the default) is the calendar year. More than 12 is a large report and needs the user's confirmation."),
  confirmed: z
    .boolean()
    .default(false)
    .describe("Only for a report over 12 months in a client WITHOUT task support: true after the user has said yes to the large report. Ignored when the client supports tasks, which ask the user themselves."),
});
export const CONFIRM_KEY = "confirm-large-report";
export const POLL_INTERVAL_MS = 2000;

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

export type TaskView = {
  taskId: string;
  status: TaskStatus;
  statusMessage: string;
  createdAt: string;
  lastUpdatedAt: string;
  /** null: the run row is kept, so the handle does not expire. */
  ttlMs: null;
  pollIntervalMs: number;
  inputRequests?: Record<string, unknown>;
  result?: { content: { type: "text"; text: string }[]; structuredContent: Record<string, unknown> };
  error?: { code: number; message: string };
};

export type TaskRow = {
  run_id: string;
  report_year: number;
  report_months: number;
  started_by: string;
  status: "running" | "waiting_confirmation" | "waiting_approval" | "published" | "refused" | "failed" | "cancelled";
  current_step: string;
  pages_done: number;
  pages_total: number | null;
  reason: string | null;
  summary: ReportSummary | null;
  approved_by: string | null;
  published_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

/** One run of the CALLER'S company. The org_id filter and row-level security both apply, so another company's ID finds nothing. */
async function loadRow(db: Db, orgId: string, taskId: string): Promise<TaskRow | undefined> {
  const rows = await db.forTenant(orgId, "read", (tx) =>
    tx.query<TaskRow>(
      `SELECT run_id, report_year, report_months, started_by, status, current_step, pages_done, pages_total, reason, summary,
              approved_by, published_at, created_at, updated_at
       FROM sales_reports WHERE org_id = $1 AND run_id = $2`,
      [orgId, taskId],
    ),
  );
  return rows[0];
}

const iso = (d: string | Date) => new Date(d).toISOString();
const money = (n: number) => n.toLocaleString("en-US");

function reportText(row: TaskRow): string {
  const s = row.summary!;
  const top = s.top_products[0];
  const best = s.top_customers[0];
  const head = `Sales report for ${row.report_months} month(s) ending December ${row.report_year}: ${s.orders} orders, ${s.units} units, revenue ${money(s.revenue)} PKR.`;
  const who = [top ? `Top product: ${top.name} (${money(top.revenue)} PKR).` : "", best ? `Top customer: ${best.name} (${money(best.revenue)} PKR).` : ""].filter(Boolean).join(" ");
  const state =
    row.status === "published"
      ? "It is published."
      : row.status === "waiting_approval"
        ? "It is NOT published yet: an admin must approve it with approve_report (run_id " + row.run_id + ")."
        : `It was not published (${row.reason ?? row.status}).`;
  return [head, who, state].filter(Boolean).join(" ");
}

/** Maps one run row to the task the extension describes. A pure function, so every state can be tested without a database. */
export function toTask(row: TaskRow): TaskView {
  const base = { taskId: row.run_id, createdAt: iso(row.created_at), lastUpdatedAt: iso(row.updated_at), ttlMs: null, pollIntervalMs: POLL_INTERVAL_MS } as const;

  // The numbers exist: the task is completed. Publishing is a separate, later decision of an admin (approve_report),
  // so a report waiting for approval is a finished task whose result says it is not published yet.
  if (row.summary && row.status !== "failed" && row.status !== "cancelled") {
    const published = row.status === "published";
    return {
      ...base,
      status: "completed",
      statusMessage: published ? "Report built and published." : row.status === "waiting_approval" ? "Report built. Waiting for an admin to approve it." : `Report built, not published: ${row.reason ?? row.status}`,
      result: {
        content: [{ type: "text", text: reportText(row) }],
        structuredContent: {
          run_id: row.run_id, year: row.report_year, months: row.report_months, published,
          awaiting_approval: row.status === "waiting_approval", reason: row.reason, summary: row.summary,
        },
      },
    };
  }

  switch (row.status) {
    case "waiting_confirmation":
      return {
        ...base,
        status: "input_required",
        statusMessage: "This report covers more than a year of orders. Waiting for you to confirm it.",
        inputRequests: {
          [CONFIRM_KEY]: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: `This report covers ${row.report_months} months of orders, up to the end of ${row.report_year}: more than a year. It reads a lot of data and takes a while. Build it?`,
              requestedSchema: {
                type: "object",
                properties: { confirm: { type: "boolean", title: "Build the large report", description: "Yes builds it. No cancels the task." } },
                required: ["confirm"],
              },
            },
          },
        },
      };
    case "running": {
      const pages = row.pages_total != null ? ` (page ${row.pages_done} of ${row.pages_total})` : "";
      return { ...base, status: "working", statusMessage: `${row.current_step}${pages}` };
    }
    case "failed":
      return { ...base, status: "failed", statusMessage: row.reason ?? "The report failed.", error: { code: -32603, message: row.reason ?? "The report failed. Start it again." } };
    default:
      // cancelled, or refused before any numbers existed (for example the starter left the company).
      return { ...base, status: "cancelled", statusMessage: row.reason ?? "The task was cancelled." };
  }
}

// ----------------------------------------------------------------- the methods

export type TaskDeps = ReportDeps & { terminate: Terminator; confirm: Confirmer; start: Starter };
export const realTaskDeps: TaskDeps = { ...realDeps, terminate: terminateInstance, confirm: sendConfirmation, start: startInstance };

async function stop(db: Db, orgId: string, taskId: string, reason: string, deps: TaskDeps) {
  await finish(db, orgId, taskId, "cancelled", "cancelled", reason);
  try {
    await deps.terminate(taskId);
  } catch (error) {
    // The row already says cancelled, and every step of the run only moves a LIVE row forward, so a run that
    // is still going can no longer save or publish anything. Say so in the log (never the message).
    console.error("terminate failed", { runId: taskId, orgId, name: (error as Error).name });
  }
}

/**
 * tasks/get. Null when the task is not the caller's company's (or does not exist).
 * A task that has waited for a confirmation from someone who is no longer a member
 * is cancelled here, as soon as anybody looks at it, not left asking a ghost.
 */
export async function getTask(ctx: TenantContext, db: Db, taskId: string, deps: TaskDeps = realTaskDeps): Promise<TaskView | null> {
  let row = await loadRow(db, ctx.orgId, taskId);
  if (!row) return null;
  if (row.status === "waiting_confirmation" && (await deps.roleOf(row.started_by, ctx.orgId)) === null) {
    await stop(db, ctx.orgId, taskId, REASONS.confirmerGone, deps);
    row = (await loadRow(db, ctx.orgId, taskId)) ?? row;
  }
  return toTask(row);
}

/** tasks/cancel. False when the task is not the caller's to cancel (looks the same as a task that does not exist). */
export async function cancelTask(ctx: TenantContext, db: Db, taskId: string, deps: TaskDeps = realTaskDeps): Promise<boolean> {
  const row = await loadRow(db, ctx.orgId, taskId);
  if (!row) return false;
  const role = await deps.roleOf(ctx.userId, ctx.orgId); // read now, not from the token
  if (role === null || (row.started_by !== ctx.userId && role !== "admin")) return false;
  if (row.status === "running" || row.status === "waiting_confirmation") await stop(db, ctx.orgId, taskId, REASONS.cancelledByUser, deps);
  return true; // already finished or cancelled: nothing to stop, the acknowledgement is the same
}

const InputResponseSchema = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.record(z.string(), z.unknown()).optional() });

/**
 * tasks/update: the answer to the confirmation. Only the person who started the
 * task may answer, and only while still a member. The Workflow checks both again
 * when the answer reaches it. False when the task is not theirs.
 */
export async function answerTask(ctx: TenantContext, db: Db, taskId: string, inputResponses: unknown, deps: TaskDeps = realTaskDeps): Promise<boolean> {
  const row = await loadRow(db, ctx.orgId, taskId);
  if (!row || row.started_by !== ctx.userId) return false;
  if ((await deps.roleOf(ctx.userId, ctx.orgId)) === null) return false;
  if (row.status !== "waiting_confirmation") return true; // nothing is outstanding: the spec says to ignore it

  const responses = z.record(z.string(), z.unknown()).safeParse(inputResponses);
  const answer = responses.success ? InputResponseSchema.safeParse(responses.data[CONFIRM_KEY]) : undefined;
  if (!answer?.success) throw new InputProblem(`inputResponses must have a "${CONFIRM_KEY}" answer with an action of accept, decline or cancel.`);
  const confirmed = answer.data.action === "accept" && answer.data.content?.confirm === true;
  await deps.confirm(taskId, { userId: ctx.userId, orgId: ctx.orgId, confirmed });
  return true;
}

/**
 * The call that creates a task: starts the report run and returns its handle.
 * `months` over a year makes the new task input_required from its first moment.
 */
export async function createReportTask(ctx: TenantContext, db: Db, year: number, months: number, deps: Pick<TaskDeps, "start"> = realTaskDeps): Promise<{ started: StartedReport; task: TaskView } > {
  const started = await startReport(ctx, db, year, deps.start, { months });
  const row = await loadRow(db, ctx.orgId, started.runId);
  if (!row) throw new Error("the new report run was not found");
  return { started, task: toTask(row) };
}

export { LARGE_REPORT_MONTHS };
