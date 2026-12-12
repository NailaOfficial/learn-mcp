import { env } from "cloudflare:workers";
import { span } from "./trace";
import { z } from "zod";
import { getDb, lookupTier, pgCode, type Db } from "./db";
import { lookupRole } from "./identity";
import { importUnits, jobsGate, planAllowsJobs } from "./billing";
import { InputProblem, createOrder } from "./orders";
import { announceEvents } from "./event-queue";
import { envelope, type TenantContext, type TenantEnvelope } from "./tenant";

/**
 * Bulk order imports with Cloudflare Queues (step 12).
 *
 * The flow, in four parts:
 *   1. startImport (a tool call): checks the CSV, saves one import_rows row per
 *      line, and puts the good lines on the queue in groups of ROWS_PER_MESSAGE.
 *      It answers at once; it never creates an order itself.
 *   2. The queue holds the groups until a consumer takes them.
 *   3. processChunk (the consumer, in this same Worker, see index.ts): creates
 *      the orders for one group and marks each line created, failed or skipped.
 *   4. get_import_status (a tool call) counts the lines, so the model can tell
 *      the user how far the import got.
 *
 * Two facts shape every line below:
 *   - A queue delivers a message AT LEAST ONCE. The same group can arrive twice,
 *     or arrive again after a crash halfway through it. So every write must be
 *     safe to repeat: a line is claimed only while it is "pending", the order and
 *     the "created" mark commit in one transaction, and the order carries a
 *     request_ref (import:<id>:<row>) that the database keeps unique.
 *   - The consumer runs long after the request that started it. The person may
 *     have been removed from the company, or demoted, in the meantime. So it asks
 *     D1 for their role again before every order and stops if they are no longer
 *     an admin (AGENTS.md, "Authority at run time").
 */

export const MAX_ROWS = 500;
export const MAX_CSV_CHARS = 60_000;
/** Small groups: one slow or failing group only holds back ten lines, and a retry redoes ten, not five hundred. */
export const ROWS_PER_MESSAGE = 10;

export class QueueProblem extends Error {}

// ---------------------------------------------------------------- the CSV

export type ImportRow = { rowNo: number; customer: string; product: string; quantity: number; orderDate: string };
export type RejectedRow = { rowNo: number; problem: string };

/** Splits one CSV line. Handles "quoted, fields" and "" for a quote. A quoted field can't span lines. */
function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

const isRealDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/**
 * Reads the CSV: a header line with customer, product, quantity and (optionally)
 * order_date, then one order line per row (one product per order). Lines that are
 * wrong in shape are returned as `rejected` with the reason; they are never queued.
 * Lines that are well formed but name a customer or product that doesn't exist are
 * only found out later, by the consumer, which has the database.
 */
export function parseOrdersCsv(csv: string, today = new Date().toISOString().slice(0, 10)): { rows: ImportRow[]; rejected: RejectedRow[] } {
  if (csv.length > MAX_CSV_CHARS) throw new InputProblem(`The CSV is too long (${csv.length} characters). Send at most ${MAX_CSV_CHARS}, or split it into smaller files.`);
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  const headerLine = lines.shift();
  const header = splitLine(headerLine ?? "").map((h) => h.toLowerCase());
  const col = (name: string) => header.indexOf(name);
  for (const need of ["customer", "product", "quantity"]) {
    if (col(need) === -1) throw new InputProblem(`The first line must be a header with the columns customer, product, quantity and (optional) order_date. "${need}" is missing.`);
  }
  const body = lines.map((text, i) => ({ text, rowNo: i + 1 })).filter((l) => l.text.trim() !== "");
  if (body.length === 0) throw new InputProblem("The CSV has a header but no order lines.");
  if (body.length > MAX_ROWS) throw new InputProblem(`The CSV has ${body.length} order lines. Send at most ${MAX_ROWS} at a time.`);

  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  for (const { text, rowNo } of body) {
    const cells = splitLine(text);
    const get = (name: string) => (col(name) === -1 ? "" : (cells[col(name)] ?? ""));
    const customer = get("customer");
    const product = get("product");
    const quantity = Number(get("quantity"));
    const orderDate = get("order_date") || today;
    const problem =
      !customer || customer.length > 200 ? "customer is empty or longer than 200 characters"
      : !product || product.length > 200 ? "product is empty or longer than 200 characters"
      : !Number.isInteger(quantity) || quantity < 1 || quantity > 10_000 ? `quantity "${get("quantity")}" must be a whole number from 1 to 10,000`
      : !isRealDate(orderDate) ? `order_date "${orderDate}" must be a real date like 2026-11-30`
      : orderDate > today ? `order_date ${orderDate} is in the future`
      : orderDate < "2020-01-01" ? `order_date ${orderDate} is too far back (2020 or later)`
      : null;
    if (problem) rejected.push({ rowNo, problem });
    else rows.push({ rowNo, customer, product, quantity, orderDate });
  }
  return { rows, rejected };
}

// ------------------------------------------------------- the queue message

/**
 * What goes on the queue. `envelope` is the tenant envelope (AGENTS.md,
 * "Background work"): the company, the user who started the import and the
 * request it came from. The consumer trusts none of it: it re-checks the user's
 * role, and the SQL only finds rows of that company that this user started.
 */
const MessageSchema = z.object({
  kind: z.literal("import_chunk"),
  envelope: z.object({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(64) }),
  importId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  rows: z
    .array(
      z.object({
        rowNo: z.number().int().min(1),
        customer: z.string().min(1).max(200),
        product: z.string().min(1).max(200),
        quantity: z.number().int().min(1).max(10_000),
        orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
    .min(1)
    .max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof MessageSchema>;

/** Sends messages to the queue. In production this is env.ORDER_IMPORTS.sendBatch; tests pass their own. */
export type Sender = (messages: ImportMessage[]) => Promise<void>;

export const sendToQueue: Sender = async (messages) => {
  const queue = (env as unknown as { ORDER_IMPORTS: Queue<ImportMessage> }).ORDER_IMPORTS;
  await span("queue.sendBatch", { "queue.messages": messages.length }, () => queue.sendBatch(messages.map((body) => ({ body, contentType: "json" }))));
};

// ------------------------------------------------------- 1. start an import

export type StartedImport = { importId: string; total: number; queued: number; rejected: RejectedRow[] };

export async function startImport(ctx: TenantContext, db: Db, csv: string, send: Sender = sendToQueue): Promise<StartedImport> {
  const { rows, rejected } = parseOrdersCsv(csv);
  // Step 20: the plan must include imports and have room for them. Units are used up here, before anything is saved.
  if (rows.length > 0) {
    const refused = await jobsGate(ctx, importUnits(rows.length));
    if (refused) throw new QueueProblem(refused);
  }
  const total = rows.length + rejected.length;
  const importId = crypto.randomUUID();
  const rejectedNos = new Set(rejected.map((r) => r.rowNo));
  const all = [...rows.map((r) => r.rowNo), ...rejectedNos].sort((a, b) => a - b);

  await db.forTenant(ctx.orgId, "write", async (tx) => {
    await tx.query(`INSERT INTO imports (id, org_id, created_by, request_id, total_rows) VALUES ($1, $2, $3, $4, $5)`, [importId, ctx.orgId, ctx.userId, ctx.requestId, total]);
    const problems = new Map(rejected.map((r) => [r.rowNo, r.problem]));
    await tx.query(
      `INSERT INTO import_rows (org_id, import_id, row_no, status, problem)
       SELECT $1, $2, t.n, CASE WHEN t.p IS NULL THEN 'pending' ELSE 'failed' END, t.p
       FROM unnest($3::int[], $4::text[]) AS t(n, p)`,
      [ctx.orgId, importId, all, all.map((n) => problems.get(n) ?? null)],
    );
  });

  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) {
    messages.push({ kind: "import_chunk", envelope: envelope(ctx), importId, rows: rows.slice(i, i + ROWS_PER_MESSAGE) });
  }
  if (messages.length > 0) {
    try {
      await send(messages);
    } catch (error) {
      // Nothing is on the queue, so nothing would ever mark these lines. Mark them now.
      console.error("queue send failed", { importId, orgId: ctx.orgId, name: (error as Error).name });
      await markRows(db, ctx.orgId, ctx.userId, importId, rows.map((r) => r.rowNo), "failed", "Could not be put on the queue. Start the import again.");
      throw new QueueProblem("The import could not be queued just now, so nothing was created. Try again in a moment.");
    }
  }
  return { importId, total, queued: rows.length, rejected };
}

// ------------------------------------------------ 2. the consumer, one group

/** Marks lines that are still "pending". A line already marked is never touched again. */
async function markRows(db: Db, orgId: string, userId: string, importId: string, rowNos: number[], status: "failed" | "skipped", problem: string): Promise<void> {
  if (rowNos.length === 0) return;
  await db.forTenant(orgId, "write", (tx) =>
    tx.query(
      `UPDATE import_rows r SET status = $5, problem = $6, updated_at = now()
       FROM imports i
       WHERE r.org_id = $1 AND r.import_id = $2 AND r.row_no = ANY($3::int[]) AND r.status = 'pending'
         AND i.org_id = r.org_id AND i.id = r.import_id AND i.created_by = $4`,
      [orgId, importId, rowNos, userId, status, problem.slice(0, 300)],
    ),
  );
}

export const STOPPED_PLAN = "Skipped: the company's plan no longer includes bulk imports, so nothing more was created.";
export const STOPPED = "Skipped: the person who started this import is no longer an admin of the company, so nothing more was created.";

/**
 * Creates the orders for one group. Returns normally when the group is finished
 * (including when it was stopped on purpose); throws when something may work
 * on a later try (the database was unreachable), and the queue then delivers
 * the group again. Lines that are already marked are skipped, so a repeat is harmless.
 */
export async function processChunk(raw: unknown, authDb: D1Database = env.AUTH_DB): Promise<"done" | "dropped"> {
  const parsed = MessageSchema.safeParse(raw);
  if (!parsed.success) {
    // A message that can never be understood would fail forever. Drop it and say so.
    console.error("import message dropped: not a valid import_chunk");
    return "dropped";
  }
  const { envelope: who, importId, rows } = parsed.data;
  const db = getDb((await lookupTier(who.orgId)).dbBinding);
  let created = 0;

  for (const [i, row] of rows.entries()) {
    // The authority check: right before each order, not once at the start.
    const role = await lookupRole(authDb, who.userId, who.orgId);
    if (role !== "admin") {
      console.warn("import stopped: user is no longer an admin", { orgId: who.orgId, requestId: who.requestId, importId, role: role ?? "removed" });
      await markRows(db, who.orgId, who.userId, importId, rows.slice(i).map((r) => r.rowNo), "skipped", STOPPED);
      return "done";
    }
    // Step 20: the plan is checked again too. A cancellation after the import started stops it here, line by line.
    if (!(await planAllowsJobs(who.orgId))) {
      console.warn("import stopped: the company's plan no longer includes imports", { orgId: who.orgId, requestId: who.requestId, importId });
      await markRows(db, who.orgId, who.userId, importId, rows.slice(i).map((r) => r.rowNo), "skipped", STOPPED_PLAN);
      return "done";
    }
    try {
      await db.forTenant(who.orgId, "write", async (tx) => {
        // Claim the line. Only the person who started the import, in this company, and only while pending.
        const claimed = await tx.query(
          `SELECT r.row_no FROM import_rows r
           JOIN imports i ON i.org_id = r.org_id AND i.id = r.import_id
           WHERE r.org_id = $1 AND r.import_id = $2 AND r.row_no = $3 AND r.status = 'pending' AND i.created_by = $4
           FOR UPDATE OF r`,
          [who.orgId, importId, row.rowNo, who.userId],
        );
        if (claimed.length === 0) return; // already done by an earlier delivery, or not ours
        const order = await createOrder(tx, who.orgId, {
          customer: row.customer,
          items: [{ product: row.product, quantity: row.quantity }],
          orderDate: row.orderDate,
          requestRef: `import:${importId}:${row.rowNo}`,
          by: { userId: who.userId, requestId: who.requestId },
        });
        if (!order.alreadyCreated) created++;
        await tx.query(
          `UPDATE import_rows SET status = 'created', order_no = $4, problem = NULL, updated_at = now() WHERE org_id = $1 AND import_id = $2 AND row_no = $3`,
          [who.orgId, importId, row.rowNo, order.order_no],
        );
      });
    } catch (error) {
      if (!(error instanceof InputProblem)) throw error; // the database: let the queue try again
      // The line itself is wrong (no such customer or product). Retrying can't fix it: record it and go on.
      await markRows(db, who.orgId, who.userId, importId, [row.rowNo], "failed", error.message);
    }
  }
  // One message for the whole group, after its orders were committed (the events are already in the outbox).
  if (created > 0) await announceEvents(who);
  return "done";
}

// ------------------------------------------------ 3. the dead-letter queue

/**
 * A group lands in the dead-letter queue after the main queue gave up on it
 * (max_retries). Nobody is waiting for it, so this consumer only records the
 * truth: the lines that are still pending are marked failed, so the status
 * tool tells the user instead of showing "running" forever. It creates nothing,
 * so it needs no authority check of its own.
 */
export async function recordDeadLetter(raw: unknown): Promise<"done" | "dropped"> {
  const parsed = MessageSchema.safeParse(raw);
  if (!parsed.success) return "dropped";
  const { envelope: who, importId, rows } = parsed.data;
  const db = getDb((await lookupTier(who.orgId)).dbBinding);
  await markRows(db, who.orgId, who.userId, importId, rows.map((r) => r.rowNo), "failed", "Gave up after several tries because the database kept failing. Import these lines again.");
  console.error("import group gave up", { orgId: who.orgId, requestId: who.requestId, importId, rows: rows.length });
  return "done";
}

/** The Worker's queue() entry point. Each message is acknowledged or retried on its own. */
export async function handleQueue(batch: MessageBatch<unknown>, authDb: D1Database = env.AUTH_DB): Promise<void> {
  const dead = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    try {
      await (dead ? recordDeadLetter(message.body) : processChunk(message.body, authDb));
      message.ack();
    } catch (error) {
      // Only the Postgres error code is logged, never the message: it can quote row values.
      console.error("import message failed, will retry", { code: pgCode(error) ?? "none", attempts: message.attempts });
      message.retry({ delaySeconds: Math.min(60, 5 * 2 ** (message.attempts - 1)) });
    }
  }
}

// ------------------------------------------------------ 4. the status

export type ImportSummary = {
  import_id: string;
  status: "running" | "finished" | "finished_with_problems" | "stopped";
  total: number;
  created: number;
  failed: number;
  skipped: number;
  pending: number;
  started_at: string;
};
export type ImportProblem = { row: number; status: string; problem: string };

type CountRow = { id: string; total_rows: number; created: number; failed: number; skipped: number; pending: number; created_at: string };

/** Progress is counted from the lines, never stored as a number that two deliveries could both bump. */
export async function importStatus(db: Db, orgId: string, importId?: string): Promise<{ imports: ImportSummary[]; problems: ImportProblem[]; orders: string[] }> {
  return db.forTenant(orgId, "read", async (tx) => {
    const counts = await tx.query<CountRow>(
      `SELECT i.id, i.total_rows, i.created_at::text AS created_at,
              count(*) FILTER (WHERE r.status = 'created')::int AS created,
              count(*) FILTER (WHERE r.status = 'failed')::int  AS failed,
              count(*) FILTER (WHERE r.status = 'skipped')::int AS skipped,
              count(*) FILTER (WHERE r.status = 'pending')::int AS pending
       FROM imports i JOIN import_rows r ON r.org_id = i.org_id AND r.import_id = i.id
       WHERE i.org_id = $1 AND ($2::text IS NULL OR i.id = $2)
       GROUP BY i.id ORDER BY i.created_at DESC, i.id LIMIT 5`,
      [orgId, importId ?? null],
    );
    const imports = counts.map((c) => ({
      import_id: c.id,
      status: (c.pending > 0 ? "running" : c.skipped > 0 ? "stopped" : c.failed > 0 ? "finished_with_problems" : "finished") as ImportSummary["status"],
      total: c.total_rows,
      created: c.created,
      failed: c.failed,
      skipped: c.skipped,
      pending: c.pending,
      started_at: c.created_at,
    }));
    if (!importId || imports.length === 0) return { imports, problems: [], orders: [] };
    const problems = await tx.query<{ row_no: number; status: string; problem: string }>(
      `SELECT row_no, status, problem FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status IN ('failed', 'skipped') ORDER BY row_no LIMIT 20`,
      [orgId, importId],
    );
    const orders = await tx.query<{ order_no: string }>(
      `SELECT order_no FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'created' ORDER BY row_no LIMIT 10`,
      [orgId, importId],
    );
    return { imports, problems: problems.map((p) => ({ row: p.row_no, status: p.status, problem: p.problem })), orders: orders.map((o) => o.order_no) };
  });
}

export type { TenantEnvelope };
