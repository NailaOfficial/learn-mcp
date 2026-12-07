import { checkWriteLimit } from "./server";
import { dbFor } from "./db";
import { InputProblem } from "./orders";
import { WorkflowProblem } from "./reports";
import { GENERATE_TOOL, GenerateReportInput, TASKS_EXTENSION, answerTask, cancelTask, createReportTask, getTask, realTaskDeps, type TaskDeps } from "./tasks";
import type { TenantContext } from "./tenant";

/**
 * The wire side of Tasks (step 14). The SDK has no Tasks runtime, so index.ts
 * calls this with every authenticated POST to /mcp BEFORE the MCP handler:
 *
 *   tasks/get, tasks/update, tasks/cancel   answered here, from the run row
 *   tools/call generate_sales_report        answered here with a task, but ONLY for a
 *                                           client that declared the extension
 *   anything else                           returns undefined: the normal MCP handler answers
 *
 * A client that did not declare io.modelcontextprotocol/tasks never gets a task:
 * its generate_sales_report call goes to the ordinary tool (report-tools.ts),
 * which starts the run and answers with a run_id for the step 13 status tools.
 */
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const TASK_ID = /^[A-Za-z0-9-]{8,64}$/;

const MISSING_CAPABILITY = -32021;
const HEADER_MISMATCH = -32020;
const INVALID_PARAMS = -32602;

type Rpc = { jsonrpc: "2.0"; id: unknown; method: string; params?: Record<string, unknown> };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** True when this request's own capabilities include the Tasks extension. */
export function clientSupportsTasks(params: Record<string, unknown> | undefined): boolean {
  const meta = params?._meta;
  const caps = isRecord(meta) ? meta[CLIENT_CAPABILITIES_KEY] : undefined;
  const extensions = isRecord(caps) ? caps.extensions : undefined;
  return isRecord(extensions) && isRecord(extensions[TASKS_EXTENSION]);
}

const result = (id: unknown, body: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id, result: body });
const rpcError = (id: unknown, code: number, message: string, data?: unknown, status = 200) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } }, { status });

/** Returns the response, or undefined when this is not a Tasks request and the MCP handler should answer. */
export async function handleTasksHttp(request: Request, ctx: TenantContext, deps: TaskDeps = realTaskDeps): Promise<Response | undefined> {
  if (request.method !== "POST") return undefined;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return undefined; // not JSON: the MCP handler gives its own error
  }
  if (!isRecord(body) || typeof body.method !== "string") return undefined;
  const rpc = body as Rpc;
  const params = isRecord(rpc.params) ? rpc.params : undefined;
  const supports = clientSupportsTasks(params);

  // ------------------------------------------------------- tasks/get, update, cancel
  if (rpc.method === "tasks/get" || rpc.method === "tasks/update" || rpc.method === "tasks/cancel") {
    if (!supports) {
      return rpcError(rpc.id, MISSING_CAPABILITY, "Missing required client capability", { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
    }
    const taskId = params?.taskId;
    if (typeof taskId !== "string" || !TASK_ID.test(taskId)) return rpcError(rpc.id, INVALID_PARAMS, "Invalid params: taskId must be a task ID from a tasks result.");
    // SEP-2663: over HTTP the client mirrors params.taskId in the Mcp-Name header, so a router can send every call for a task to one place.
    const header = request.headers.get("mcp-name");
    if (header !== null && header !== taskId) return rpcError(rpc.id, HEADER_MISMATCH, "Mcp-Name header does not match params.taskId", undefined, 400);

    // A task of another company, and a task that does not exist, get this same answer.
    const unknown = () => rpcError(rpc.id, INVALID_PARAMS, "Invalid params: unknown task.");
    try {
      const db = dbFor(ctx);
      if (rpc.method === "tasks/get") {
        const task = await getTask(ctx, db, taskId, deps);
        return task ? result(rpc.id, { resultType: "complete", ...task }) : unknown();
      }
      if (rpc.method === "tasks/cancel") {
        return (await cancelTask(ctx, db, taskId, deps)) ? result(rpc.id, { resultType: "complete" }) : unknown();
      }
      return (await answerTask(ctx, db, taskId, params?.inputResponses, deps)) ? result(rpc.id, { resultType: "complete" }) : unknown();
    } catch (error) {
      if (error instanceof InputProblem) return rpcError(rpc.id, INVALID_PARAMS, `Invalid params: ${error.message}`);
      console.error("tasks request failed", { method: rpc.method, orgId: ctx.orgId, name: (error as Error).name });
      return rpcError(rpc.id, -32603, "The task could not be read just now. Try again in a moment.");
    }
  }

  // ------------------------------------------------------- tools/call that creates a task
  if (rpc.method === "tools/call" && params?.name === GENERATE_TOOL && supports) {
    const input = GenerateReportInput.safeParse(params.arguments);
    // Bad arguments: let the MCP handler produce its standard validation error.
    if (!input.success) return undefined;
    // `confirmed` is ignored here: a client with tasks asks the USER through input_required, so the model cannot skip them.
    const { year, months } = input.data;
    const limited = await checkWriteLimit(ctx);
    if (limited) return result(rpc.id, { resultType: "complete", ...limited });
    try {
      const { task } = await createReportTask(ctx, dbFor(ctx), year, months, deps);
      return result(rpc.id, { resultType: "task", ...task });
    } catch (error) {
      if (error instanceof WorkflowProblem) return result(rpc.id, { resultType: "complete", isError: true, content: [{ type: "text", text: error.message }] });
      console.error("task creation failed", { orgId: ctx.orgId, name: (error as Error).name });
      return result(rpc.id, { resultType: "complete", isError: true, content: [{ type: "text", text: "The sales database didn't answer just now. Try again in a moment." }] });
    }
  }

  return undefined;
}
