import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig, type WorkflowTimeoutDuration } from "cloudflare:workers";
import { runReport, type Outcome, type ReportParams, type StepConfig, type StepLike } from "./reports";

/**
 * The Workflow class Cloudflare runs (bound as SALES_REPORT in wrangler.jsonc,
 * exported from index.ts). It holds no logic of its own: runReport in
 * reports.ts has the steps, written against StepLike so tests can drive them.
 *
 * `event.instanceId` is the run ID the tool put in the sales_reports table, and
 * `event.payload` is the tenant envelope and the year the tool started it with.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<Outcome> {
    // The real step.do wants results it can store (JSON) and a typed config; ours are exactly that.
    const real: StepLike = {
      do: (name, config: StepConfig, fn) => step.do(name, config as WorkflowStepConfig, fn as () => Promise<never>) as Promise<never>,
      waitForEvent: (name, options) => step.waitForEvent(name, { type: options.type, timeout: options.timeout as WorkflowTimeoutDuration }),
    };
    return runReport(real, event.instanceId, event.payload);
  }
}
