import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { recordAudit } from "./audit";
import { CONFIRM_SHARE, getCompanyPlan, jobsPlanMessage, reportUnits } from "./billing";
import { ConfirmFields, confirm } from "./confirm";
import { GenerateReportInput } from "./tasks";
import { WIDGET_URI } from "./widgets";
import type { Db } from "./db";
import { InputProblem } from "./orders";
import { LARGE_REPORT_MONTHS, WorkflowProblem, approveReport, reportStatus, startReport, type ReportRun } from "./reports";
import { READ_ONLY, checkWriteLimit, databaseError, forbidden, inputProblem, table } from "./server";
import type { TenantContext } from "./tenant";

/**
 * Three tools drive the durable sales report (step 13). start_sales_report
 * answers in a moment with a run ID; get_report_status says which step the run
 * is on and, when it has one, shows the report; approve_report (admins only)
 * releases the final publish step. None of them takes a company or user ID:
 * the company is the caller's, and a run ID from another company finds nothing.
 */
const RunSchema = z.object({
  run_id: z.string(),
  year: z.number(),
  months: z.number(),
  status: z.enum(["running", "waiting_confirmation", "waiting_approval", "published", "refused", "failed", "cancelled"]),
  current_step: z.string(),
  pages_done: z.number(),
  pages_total: z.number().nullable(),
  reason: z.string().nullable(),
  approved_by: z.string().nullable(),
  published_at: z.string().nullable(),
  started_at: z.string(),
  summary: z
    .object({
      year: z.number(),
      orders: z.number(),
      lines: z.number(),
      units: z.number(),
      revenue: z.number(),
      months: z.array(z.object({ month: z.string(), units: z.number(), revenue: z.number() })),
      top_products: z.array(z.object({ name: z.string(), units: z.number(), revenue: z.number() })),
      top_customers: z.array(z.object({ name: z.string(), units: z.number(), revenue: z.number() })),
    })
    .nullable(),
});

const NEXT: Record<ReportRun["status"], string> = {
  waiting_confirmation: "It is a large report (more than a year) and waits for the person who started it to confirm. Ask them, then call generate_sales_report again with confirmed true.",
  cancelled: "The report was cancelled (see the reason). Start a new report if it is still needed.",
  running: "It is still being built. Wait a few seconds and call get_report_status again.",
  waiting_approval: "The report is ready and waits for an admin. An admin calls approve_report with this run_id to publish it.",
  published: "The report is published.",
  refused: "The report was not published (see the reason). Start a new report if it is still needed.",
  failed: "The report failed (see the reason). Start a new report.",
};

function describe(r: ReportRun): string {
  const where = r.pages_total != null ? ` Page ${r.pages_done} of ${r.pages_total}.` : "";
  const head = `Report ${r.run_id} for ${r.months} month(s) ending December ${r.year}: ${r.status}. Step: ${r.current_step}.${where}`;
  const why = r.reason ? `\nReason: ${r.reason}` : "";
  const s = r.summary;
  const body = s
    ? `\n${s.orders} orders, ${s.units} units, revenue ${s.revenue.toLocaleString("en-US")} PKR.\n` +
      (s.months.length ? `The company's orders in that window run from ${s.months[0]!.month} to ${s.months[s.months.length - 1]!.month}; there are none outside those months.\n` : "") +
      table(["month", "units", "revenue"], s.months) +
      "\nTop products:\n" + table(["name", "units", "revenue"], s.top_products) +
      "\nTop customers:\n" + table(["name", "units", "revenue"], s.top_customers)
    : "";
  return `${head}${why}${body}\n${NEXT[r.status]}`;
}

export function registerReportTools(server: McpServer, ctx: TenantContext, db: Db) {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "ONLY for the plain 12 month calendar-year report, and only when generate_sales_report is not available. For any other period (for example the last 18 months) or a report that needs the person to confirm, use generate_sales_report instead. Starts a durable yearly sales report: it reads the year's order lines in pages, adds up revenue by month, product and customer, saves the result, and then WAITS for an admin to approve it before it is published. " +
        "This call only starts the job and returns a run_id at once; the work happens in the background and can take a while. Then call get_report_status with the run_id (wait a few seconds between calls) until it says waiting_approval. " +
        "If a report for that year is already running or waiting, you get that run back instead of a second one, so do not call this again while one is in progress.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("The calendar year to report on, for example 2026."),
      }),
      outputSchema: z.object({ run_id: z.string(), year: z.number(), already_running: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ year }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const started = await startReport(ctx, db, year);
        const text = started.alreadyRunning
          ? `A report for ${year} is already in progress: run ${started.runId}. Call get_report_status with that run_id.`
          : `Report for ${year} started: run ${started.runId}. It is built in the background. Call get_report_status with that run_id in a few seconds.`;
        return { content: [{ type: "text", text }], structuredContent: { run_id: started.runId, year, already_running: started.alreadyRunning } };
      } catch (error) {
        if (error instanceof WorkflowProblem) return { isError: true as const, content: [{ type: "text" as const, text: error.message }] };
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a sales report",
      _meta: { ui: { resourceUri: WIDGET_URI.taskStatus } },
      description:
        "The tool to use for ANY sales report, a calendar year (months 12) or a longer or shorter period such as the last 18 months. Generates a durable sales report in the background: it reads the order lines in pages, adds up revenue by month, product and customer, and saves the result. " +
        "year is the year the report ends in; months (default 12) is how many months it covers. More than 12 months is a large report that needs the user's confirmation first. " +
        "In a client that supports MCP Tasks this call returns a TASK at once: follow it with the task's own status (the client does this), and answer its confirmation question with the user. " +
        "In a client without Tasks it returns a run_id: call get_report_status with it every few seconds. A report over 12 months then asks the user to type build to confirm (the server asks; do not answer for them). " +
        "A progress widget shows the run and then the report. Publishing is separate: when the numbers are ready an admin approves them with approve_report. If a report for that year is already in progress you get that one back.",
      inputSchema: GenerateReportInput.extend(ConfirmFields),
      outputSchema: z.object({ run_id: z.string(), year: z.number(), months: z.number(), already_running: z.boolean(), status: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    // Only reached by clients WITHOUT task support (tasks-http.ts answers the others): the step 13 style answer.
    async (input, extra) => {
      const { year, months } = input;
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      // Step 20: a plan without reports is told so BEFORE the user is asked to confirm anything.
      const noPlan = await jobsPlanMessage(ctx);
      if (noPlan) return { isError: true as const, content: [{ type: "text" as const, text: noPlan }] };
      // The old `confirmed` flag is ignored: a model could set it without asking anyone. The server asks (src/confirm.ts).
      // Ask when the report is large (over 12 months) OR would use a big share of this month's allowance (step 20).
      const units = reportUnits(months);
      const { plan } = await getCompanyPlan(ctx.orgId);
      const share = units / plan.monthlyUnits;
      if (months > LARGE_REPORT_MONTHS || share >= CONFIRM_SHARE) {
        const cost = `It uses ${units} of your company's ${plan.monthlyUnits} units for this month (${Math.round(share * 100)}% of the ${plan.name} plan's monthly limit).`;
        const sure = await confirm({ who: ctx, db, extra, tool: "generate_sales_report", args: input, expect: "build", summary: `This builds a sales report covering ${months} months ending ${year}. ${cost}` });
        if (!sure.proceed) return sure.result;
      }
      try {
        const started = await startReport(ctx, db, year, undefined, { months, confirmed: months > LARGE_REPORT_MONTHS });
        const text = started.alreadyRunning
          ? `A report for ${year} is already in progress: run ${started.runId}. Call get_report_status with that run_id.`
          : `Report for ${months} month(s) ending ${year} started: run ${started.runId}. It is built in the background. Call get_report_status with that run_id in a few seconds.`;
        return { content: [{ type: "text", text }], structuredContent: { run_id: started.runId, year, months, already_running: started.alreadyRunning, status: "running" } };
      } catch (error) {
        if (error instanceof WorkflowProblem) return { isError: true as const, content: [{ type: "text" as const, text: error.message }] };
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    server,
    "get_report_status",
    {
      title: "Check a sales report",
      // The TaskStatus widget shows the same run as a progress bar and then the report, and keeps asking for itself.
      _meta: { ui: { resourceUri: WIDGET_URI.taskStatus } },
      description:
        "Show a sales report run as a progress widget and then the report: its status (running, waiting_confirmation, waiting_approval, published, refused, failed or cancelled), the step it is on, and, once the numbers are ready, the report (revenue by month, top products and customers). " +
        "Give the run_id from start_sales_report, or leave it out to see your company's latest runs. A run from another company is never shown. " +
        "If the status is running, wait a few seconds and ask again. If it is refused or failed, read the reason aloud and offer to start a new report.",
      inputSchema: z.object({
        run_id: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/, "a run ID like the one start_sales_report returned").optional().describe("The run_id from start_sales_report."),
      }),
      outputSchema: z.object({ runs: z.array(RunSchema) }),
      annotations: READ_ONLY,
    },
    async ({ run_id }) => {
      try {
        const runs = await reportStatus(db, ctx.orgId, run_id);
        if (runs.length === 0) return inputProblem(new InputProblem(run_id ? "No report run with that ID was found in your company." : "Your company has no report runs yet."));
        return { content: [{ type: "text", text: runs.map(describe).join("\n\n") }], structuredContent: { runs } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a sales report",
      description:
        "Admins only: approve a sales report that is waiting for approval, so its last step publishes it. Give the run_id from start_sales_report. " +
        "Only approve after the user has seen the report (get_report_status shows it). The server asks the user to type publish to confirm; do not answer that for them. The approval is checked again when the report is published: if you are no longer an admin by then, the report is NOT published. " +
        "After this call, ask get_report_status again to confirm it says published. Members get a 403 error.",
      inputSchema: z.object({
        run_id: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/, "a run ID like the one start_sales_report returned").describe("The run_id of the report to approve."),
        ...ConfirmFields,
      }),
      outputSchema: z.object({ run_id: z.string(), approval_sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, extra) => {
      const { run_id } = input;
      if (ctx.role !== "admin") return forbidden("approve_report");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const sure = await confirm({ who: ctx, db, extra, tool: "approve_report", args: input, expect: "publish", summary: `This approves report ${run_id}, and its last step publishes it.` });
        if (!sure.proceed) return sure.result;
        await approveReport(ctx, db, run_id);
        await recordAudit(db, ctx, "approve_report", "done", run_id);
        return {
          content: [{ type: "text", text: `Approval sent for report ${run_id}. The last step publishes it in a moment: call get_report_status to confirm it says published.` }],
          structuredContent: { run_id, approval_sent: true },
        };
      } catch (error) {
        if (error instanceof InputProblem) return inputProblem(error);
        if (error instanceof WorkflowProblem) return { isError: true as const, content: [{ type: "text" as const, text: error.message }] };
        return databaseError(error);
      }
    },
  );
}
