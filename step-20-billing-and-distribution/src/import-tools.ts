import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Db } from "./db";
import { recordAudit } from "./audit";
import { jobsPlanMessage } from "./billing";
import { ConfirmFields, confirm } from "./confirm";
import { MAX_CSV_CHARS, MAX_ROWS, QueueProblem, importStatus, parseOrdersCsv, startImport } from "./imports";
import { InputProblem } from "./orders";
import { READ_ONLY, checkWriteLimit, databaseError, forbidden, inputProblem, table } from "./server";
import type { TenantContext } from "./tenant";

/**
 * Two tools for bulk order imports (step 12). bulk_import_orders answers in a
 * moment: it only checks the CSV and puts the lines on a queue. The orders
 * appear in the background, and get_import_status says how far it got.
 * Neither tool takes a company or user ID; the company is the caller's.
 */
const SummarySchema = z.object({
  import_id: z.string(),
  status: z.enum(["running", "finished", "finished_with_problems", "stopped"]),
  total: z.number(),
  created: z.number(),
  failed: z.number(),
  skipped: z.number(),
  pending: z.number(),
  started_at: z.string(),
});

export function registerImportTools(server: McpServer, ctx: TenantContext, db: Db) {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import many orders from a CSV",
      description:
        `Admins only: create many orders at once from CSV text (up to ${MAX_ROWS} lines). The first line is a header: customer,product,quantity,order_date (order_date is optional and defaults to today). ` +
        "Each following line is ONE order with ONE product, using the customer's exact name or email and the product's exact catalog name. " +
        "This call only checks the file and queues the lines; it does NOT create the orders yet. It returns an import_id: call get_import_status with it (wait a few seconds between calls) and tell the user the result. " +
        "Do not call this again for the same file while it is still running, or the orders will be created twice. The server asks the user to type import to confirm, after it has checked the file; do not answer that for them. Members get a 403 error.",
      inputSchema: z.object({
        csv: z.string().min(10).max(MAX_CSV_CHARS).describe("The CSV text, header line first. Example:\ncustomer,product,quantity,order_date\nMehran Stationers,USB-C cable 1m,5,2026-11-20"),
        ...ConfirmFields,
      }),
      outputSchema: z.object({
        import_id: z.string(),
        total_rows: z.number(),
        queued: z.number(),
        rejected: z.array(z.object({ row: z.number(), problem: z.string() })),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, extra) => {
      const { csv } = input;
      if (ctx.role !== "admin") return forbidden("bulk_import_orders");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        // The file is checked FIRST (a bad header throws an InputProblem), so the user is only asked about a file that can run.
        const { rows } = parseOrdersCsv(csv);
        // Step 20: a plan without imports is told so BEFORE the user is asked to confirm anything.
        const noPlan = await jobsPlanMessage(ctx);
        if (noPlan) return { isError: true as const, content: [{ type: "text" as const, text: noPlan }] };
        const sure = await confirm({ who: ctx, db, extra, tool: "bulk_import_orders", args: input, expect: "import", summary: `This creates up to ${rows.length} orders from the CSV, and they can't be bulk-deleted afterwards.` });
        if (!sure.proceed) return sure.result;
        const started = await startImport(ctx, db, csv);
        const rejected = started.rejected.slice(0, 20).map((r) => ({ row: r.rowNo, problem: r.problem }));
        await recordAudit(db, ctx, "bulk_import_orders", "done", `import ${started.importId}, ${started.queued} lines`);
        const text =
          `Import ${started.importId} started: ${started.queued} of ${started.total} lines were queued; ${started.rejected.length} were rejected before queuing.\n` +
          (rejected.length ? table(["row", "problem"], rejected) + "\n" : "") +
          `The orders are created in the background. Call get_import_status with import_id ${started.importId} in a few seconds.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { import_id: started.importId, total_rows: started.total, queued: started.queued, rejected },
        };
      } catch (error) {
        if (error instanceof InputProblem) return inputProblem(error);
        if (error instanceof QueueProblem) return { isError: true as const, content: [{ type: "text" as const, text: error.message }] };
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check a bulk import",
      description:
        "Admins only: show how far a bulk order import got: how many lines are created, failed, skipped or still pending, with the reason for each failed or skipped line (first 20). " +
        "Give the import_id from bulk_import_orders, or leave it out to see your company's latest imports. status is running while lines are pending; if it is still running, wait a few seconds and ask again.",
      inputSchema: z.object({ import_id: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/, "an import ID like the one bulk_import_orders returned").optional().describe("The import_id from bulk_import_orders.") }),
      outputSchema: z.object({
        imports: z.array(SummarySchema),
        problems: z.array(z.object({ row: z.number(), status: z.string(), problem: z.string() })),
        orders: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async ({ import_id }) => {
      if (ctx.role !== "admin") return forbidden("get_import_status");
      try {
        const out = await importStatus(db, ctx.orgId, import_id);
        if (out.imports.length === 0) {
          return inputProblem(new InputProblem(import_id ? "No import with that ID was found in your company." : "Your company has no imports yet."));
        }
        const text =
          out.imports.map((i) => `Import ${i.import_id}: ${i.status}. ${i.created} created, ${i.failed} failed, ${i.skipped} skipped, ${i.pending} pending of ${i.total}.`).join("\n") +
          (out.problems.length ? "\nProblems:\n" + table(["row", "status", "problem"], out.problems) : "") +
          (out.orders.length ? `\nFirst orders created: ${out.orders.join(", ")}` : "");
        return { content: [{ type: "text", text }], structuredContent: out };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
