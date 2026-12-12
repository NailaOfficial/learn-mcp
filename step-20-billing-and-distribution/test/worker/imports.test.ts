import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import sampleCsv from "../../data/sample-orders.csv?raw";
import { getDb } from "../../src/db";
import { MAX_ROWS, ROWS_PER_MESSAGE, STOPPED, STOPPED_PLAN, handleQueue, importStatus, parseOrdersCsv, processChunk, recordDeadLetter, startImport, type ImportMessage } from "../../src/imports";
import { createOrder, InputProblem } from "../../src/orders";
import type { TenantContext } from "../../src/tenant";
import { countOrders, seedCompany, setPlan, setTier } from "./db-seed";
import { confirmedCall, connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Step 12: bulk imports on a queue. The consumer's code is called directly
 * with the messages a queue would deliver, so every test decides exactly which
 * messages arrive, how often and when the membership changes. One test sends
 * a real import through the tools and the local queue.
 */
type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const db = () => getDb("HYPERDRIVE");
const SHARED = "shared" as const;

function ctxOf(c: Connection): TenantContext {
  return { userId: c.userId, orgId: c.orgId, role: "admin", clientId: "test", scopes: ["sales"], tier: "shared", dbBinding: "HYPERDRIVE", requestId: crypto.randomUUID() };
}

/** A company with the demo data and an admin; the messages `startImport` would have queued are captured, not sent. */
async function newImport(csv: string) {
  const admin = await connect(unique("importer"));
  await seedCompany(admin.orgId);
  return { admin, ...(await start(admin, csv)) };
}
async function start(admin: Connection, csv: string) {
  const sent: ImportMessage[] = [];
  const started = await startImport(ctxOf(admin), db(), csv, async (m) => void sent.push(...m));
  return { started, sent };
}
const status = async (admin: Connection, importId: string) => (await importStatus(db(), admin.orgId, importId)).imports[0]!;

const line = (n: number) => `Mehran Stationers,USB-C cable 1m,${n},2026-11-20`;
const csvOf = (...lines: string[]) => ["customer,product,quantity,order_date", ...lines].join("\n");
const tenLines = Array.from({ length: 25 }, (_, i) => line(i + 1));

async function callTool(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}

describe("reading the CSV", () => {
  it("reads quoted fields, defaults the date, and rejects bad lines with the reason (never queues them)", () => {
    const { rows, rejected } = parseOrdersCsv(
      csvOf('"Stationers, Mehran",Pen,2,2026-11-01', "Quetta Corner,Pen,abc", "Quetta Corner,Pen,3,2026-02-30", "Quetta Corner,Pen,3,2999-01-01", ",Pen,1", "", "Quetta Corner,Pen,4"),
      "2026-12-06",
    );
    expect(rows).toEqual([
      { rowNo: 1, customer: "Stationers, Mehran", product: "Pen", quantity: 2, orderDate: "2026-11-01" },
      { rowNo: 7, customer: "Quetta Corner", product: "Pen", quantity: 4, orderDate: "2026-12-06" },
    ]);
    expect(rejected.map((r) => r.rowNo)).toEqual([2, 3, 4, 5]);
    expect(rejected[0]!.problem).toContain("whole number");
    expect(rejected[1]!.problem).toContain("real date");
    expect(rejected[2]!.problem).toContain("future");
    expect(rejected[3]!.problem).toContain("customer is empty");
  });

  it("refuses a missing header column, an empty file and too many lines, in words the user can act on", () => {
    expect(() => parseOrdersCsv("customer,product\nA,B")).toThrow(/"quantity" is missing/);
    expect(() => parseOrdersCsv("customer,product,quantity")).toThrow(/no order lines/);
    expect(() => parseOrdersCsv(csvOf(...Array.from({ length: MAX_ROWS + 1 }, () => line(1))))).toThrow(InputProblem);
  });
});

describe("starting an import", () => {
  it("saves every line first, queues only the good ones in groups of ten, and orders nothing yet", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines, "Quetta Corner,Pen,x"));
    expect(started).toMatchObject({ total: 26, queued: 25 });
    expect(started.rejected).toHaveLength(1);
    expect(sent.map((m) => m.rows.length)).toEqual([10, 10, 5]);
    expect(sent.every((m) => m.envelope.orgId === admin.orgId && m.envelope.userId === admin.userId && m.importId === started.importId)).toBe(true);
    expect(await status(admin, started.importId)).toMatchObject({ status: "running", total: 26, pending: 25, failed: 1, created: 0 });
    expect(await countOrders(admin.orgId, SHARED)).toBe(203);
  });

  it("marks everything failed, and says so, when the queue can't be reached", async () => {
    const admin = await connect(unique("noqueue"));
    await seedCompany(admin.orgId);
    await expect(
      startImport(ctxOf(admin), db(), csvOf(line(1), line(2)), async () => {
        throw new Error("queue down");
      }),
    ).rejects.toThrow(/could not be queued/);
    const [latest] = (await importStatus(db(), admin.orgId)).imports;
    expect(latest).toMatchObject({ status: "finished_with_problems", failed: 2, pending: 0, created: 0 });
  });
});

describe("the consumer", () => {
  it("creates one order per good line, records the bad ones with the reason, and finishes", async () => {
    const { admin, started, sent } = await newImport(csvOf(line(1), "Nobody Ltd,USB-C cable 1m,1,2026-11-20", "Mehran Stationers,Imaginary gadget,1,2026-11-20", line(3)));
    for (const m of sent) expect(await processChunk(m)).toBe("done");
    const s = await status(admin, started.importId);
    expect(s).toMatchObject({ status: "finished_with_problems", created: 2, failed: 2, pending: 0 });
    const out = await importStatus(db(), admin.orgId, started.importId);
    expect(out.problems.map((p) => p.row)).toEqual([2, 3]);
    expect(out.problems[0]!.problem).toContain('No customer called "Nobody Ltd"');
    expect(out.problems[1]!.problem).toContain('No product called "Imaginary gadget"');
    expect(out.orders).toHaveLength(2);
    expect(await countOrders(admin.orgId, SHARED)).toBe(205);
  });

  it("is safe to deliver twice: the same group again, or two copies at the same moment, creates nothing extra", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines.slice(0, 10)));
    await processChunk(sent[0]!);
    expect(await countOrders(admin.orgId, SHARED)).toBe(213);
    await processChunk(sent[0]!); // redelivery
    await Promise.all([processChunk(sent[0]!), processChunk(sent[0]!)]); // a duplicate racing the first
    expect(await countOrders(admin.orgId, SHARED)).toBe(213);
    expect(await status(admin, started.importId)).toMatchObject({ status: "finished", created: 10 });
  });

  it("picks up after a crash between 'order saved' and 'line marked': the order that exists is reused, not duplicated", async () => {
    const { admin, started, sent } = await newImport(csvOf(line(1), line(2)));
    // The first line's order was saved with its import reference, but the Worker stopped before marking the line.
    await db().forTenant(admin.orgId, "write", (tx) =>
      createOrder(tx, admin.orgId, { customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 1 }], orderDate: "2026-11-20", requestRef: `import:${started.importId}:1` }),
    );
    expect(await countOrders(admin.orgId, SHARED)).toBe(204);
    await processChunk(sent[0]!);
    expect(await countOrders(admin.orgId, SHARED)).toBe(205); // only line 2 is new
    expect(await status(admin, started.importId)).toMatchObject({ status: "finished", created: 2 });
  });
});

describe("authority at run time", () => {
  it("step 20: a plan cancelled after the import started: the rest is skipped, with the reason, and nothing more is created", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines.slice(0, 20)));
    await processChunk(sent[0]!); // the first group runs while the company is still on a paid plan
    await setPlan(admin.orgId, "free", 5_000_000_000); // Stripe says the subscription ended
    await processChunk(sent[1]!);
    expect(await status(admin, started.importId)).toMatchObject({ status: "stopped", created: 10, skipped: 10, pending: 0 });
    const out = await importStatus(db(), admin.orgId, started.importId);
    expect(out.problems[0]).toMatchObject({ status: "skipped", problem: STOPPED_PLAN });
  });

  it("a user removed from the company after starting an import: the rest is skipped, with the reason", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines.slice(0, 20)));
    await processChunk(sent[0]!); // the first group runs while they are still an admin
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2').bind(admin.userId, admin.orgId).run();
    await processChunk(sent[1]!);
    expect(await countOrders(admin.orgId, SHARED)).toBe(213); // 203 + the first ten only
    expect(await status(admin, started.importId)).toMatchObject({ status: "stopped", created: 10, skipped: 10, pending: 0 });
    const out = await importStatus(db(), admin.orgId, started.importId);
    expect(out.problems[0]).toMatchObject({ status: "skipped", problem: STOPPED });
  });

  it("a user demoted to member after starting an import: nothing more is created", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines.slice(0, 20)));
    await processChunk(sent[0]!);
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1 AND "organizationId" = ?2').bind(admin.userId, admin.orgId).run();
    await processChunk(sent[1]!);
    expect(await countOrders(admin.orgId, SHARED)).toBe(213);
    expect(await status(admin, started.importId)).toMatchObject({ status: "stopped", created: 10, skipped: 10 });
  });

  it("the check runs before EACH order, not once per group: removed in the middle of a group, the group stops there", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines.slice(0, 10)));
    // A D1 stand-in that says "admin" for three lookups and "not a member" after that.
    let lookups = 0;
    const flaky = {
      prepare: () => ({ bind: () => ({ first: async () => (++lookups <= 3 ? { role: "admin" } : null) }) }),
    } as unknown as D1Database;
    await processChunk(sent[0]!, flaky);
    expect(await countOrders(admin.orgId, SHARED)).toBe(206); // 3 orders, then it stopped
    expect(await status(admin, started.importId)).toMatchObject({ status: "stopped", created: 3, skipped: 7 });
  });

  it("a message can't borrow another person's authority: an envelope naming someone else creates nothing", async () => {
    const { admin, started, sent } = await newImport(csvOf(line(1), line(2)));
    const outsider = await connect(unique("outsider")); // a real admin, of their own company
    const forged: ImportMessage = { ...sent[0]!, envelope: { ...sent[0]!.envelope, userId: outsider.userId } };
    await processChunk(forged); // the outsider is not a member of this company: skipped
    expect(await countOrders(admin.orgId, SHARED)).toBe(203);
    expect(await status(admin, started.importId)).toMatchObject({ created: 0, pending: 2 }); // untouched: not their import
  });

  it("a message can't reach another company's import: the lines are invisible there", async () => {
    const a = await newImport(csvOf(line(1), line(2)));
    const b = await connect(unique("other-company"));
    await setTier(b.orgId, "enterprise");
    await seedCompany(b.orgId, "enterprise");
    const forged: ImportMessage = { ...a.sent[0]!, envelope: { ...a.sent[0]!.envelope, orgId: b.orgId, userId: b.userId } };
    await processChunk(forged);
    expect(await countOrders(a.admin.orgId, SHARED)).toBe(203);
    expect(await countOrders(b.orgId, "enterprise")).toBe(203);
    expect(await status(a.admin, a.started.importId)).toMatchObject({ created: 0, pending: 2 });
  });
});

describe("retries and the dead-letter queue", () => {
  const batchOf = (queue: string, body: unknown) => {
    const log: string[] = [];
    const batch = { queue, messages: [{ id: "m1", body, attempts: 2, ack: () => log.push("ack"), retry: (o?: { delaySeconds?: number }) => log.push(`retry ${o?.delaySeconds}`) }] };
    return { batch: batch as unknown as MessageBatch<unknown>, log };
  };

  it("acknowledges a finished group, and drops a message that can never be understood (it would fail forever)", async () => {
    const { sent } = await newImport(csvOf(line(1)));
    const ok = batchOf("learn-mcp-step-20-order-imports", sent[0]);
    await handleQueue(ok.batch);
    expect(ok.log).toEqual(["ack"]);
    const junk = batchOf("learn-mcp-step-20-order-imports", { hello: "world" });
    await handleQueue(junk.batch);
    expect(junk.log).toEqual(["ack"]);
  });

  it("asks the queue to try again, later each time, when something outside the line itself fails", async () => {
    const { sent } = await newImport(csvOf(line(1)));
    const broken = { prepare: () => ({ bind: () => ({ first: async () => Promise.reject(new Error("D1 unavailable")) }) }) } as unknown as D1Database;
    const b = batchOf("learn-mcp-step-20-order-imports", sent[0]);
    await handleQueue(b.batch, broken);
    expect(b.log).toEqual(["retry 10"]); // attempt 2: 5 * 2^1 seconds
  });

  it("a group that was given up on is recorded, so the status shows failures and not 'running' forever", async () => {
    const { admin, started, sent } = await newImport(csvOf(...tenLines.slice(0, 12)));
    await processChunk(sent[0]!); // ten lines done
    const dead = batchOf("learn-mcp-step-20-order-imports-dlq", sent[1]);
    await handleQueue(dead.batch);
    expect(dead.log).toEqual(["ack"]);
    expect(await status(admin, started.importId)).toMatchObject({ status: "finished_with_problems", created: 10, failed: 2, pending: 0 });
    // Finished lines are never overwritten by a late dead letter.
    expect(await recordDeadLetter(sent[0])).toBe("done");
    expect(await status(admin, started.importId)).toMatchObject({ created: 10, failed: 2 });
  });
});

describe("through the tools and the real queue", () => {
  it("an admin imports a CSV; the orders appear in the background; the status tool reports them; a member is refused; another company can't see it", async () => {
    const admin = await connect(unique("tool-admin"));
    await seedCompany(admin.orgId);
    const started = (await confirmedCall<ToolResult>(admin.token, "bulk_import_orders", { csv: csvOf(line(1), line(2), "Nobody Ltd,USB-C cable 1m,1", "Quetta Corner,Pen,zero") }, "import")).second;
    expect(started.result?.isError).toBeFalsy();
    const sc = started.result!.structuredContent as { import_id: string; total_rows: number; queued: number; rejected: { row: number }[] };
    expect(sc).toMatchObject({ total_rows: 4, queued: 3 });
    expect(sc.rejected.map((r) => r.row)).toEqual([4]);

    // The queue delivers by itself in a second or two; wait for it, as the model would.
    let last: { imports: { status: string; created: number; failed: number }[] } | undefined;
    for (let i = 0; i < 40; i++) {
      last = (await callTool(admin, "get_import_status", { import_id: sc.import_id })).result!.structuredContent as typeof last;
      if (last!.imports[0]!.status !== "running") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(last!.imports[0]).toMatchObject({ status: "finished_with_problems", created: 2, failed: 2 });
    expect(await countOrders(admin.orgId, SHARED)).toBe(205);

    const stranger = await connect(unique("tool-stranger"));
    await seedCompany(stranger.orgId);
    const peek = await callTool(stranger, "get_import_status", { import_id: sc.import_id });
    expect(peek.result?.isError).toBe(true);
    expect(peek.result?.content?.[0]?.text).toContain("No import with that ID");
  }, 30_000);

  it("a member gets a 403 from both tools, and creates nothing", async () => {
    const admin = await connect(unique("boss"));
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1').bind(admin.userId).run();
    for (const [name, args] of [
      ["bulk_import_orders", { csv: csvOf(line(1)) }],
      ["get_import_status", {}],
    ] as const) {
      const r = await callTool(admin, name, args);
      expect(r.result?.isError, name).toBe(true);
      expect(r.result?.content?.[0]?.text, name).toMatch(/Forbidden \(403\)/);
    }
  });

  it("a bad file is refused with a message the model can pass on", async () => {
    const admin = await connect(unique("bad-file"));
    const r = await callTool(admin, "bulk_import_orders", { csv: "name,price\nPen,10" });
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content?.[0]?.text).toContain("header");
  });
});

describe("the sample file", () => {
  it("data/sample-orders.csv: 8 orders are created, 2 lines are rejected before queuing, 2 fail in the consumer, each with its reason", async () => {
    const { admin, started, sent } = await newImport(sampleCsv);
    expect(started).toMatchObject({ total: 12, queued: 10 });
    for (const m of sent) await processChunk(m);
    expect(await status(admin, started.importId)).toMatchObject({ status: "finished_with_problems", created: 8, failed: 4, pending: 0 });
    const out = await importStatus(db(), admin.orgId, started.importId);
    expect(out.problems.map((p) => p.row)).toEqual([9, 10, 11, 12]);
    expect(await countOrders(admin.orgId, SHARED)).toBe(211);
  });
});

describe("sizes", () => {
  it("a full file of 500 lines becomes 50 messages, each small enough for the queue", async () => {
    const { sent, started } = await newImport(csvOf(...Array.from({ length: MAX_ROWS }, (_, i) => line((i % 9) + 1))));
    expect(started.queued).toBe(MAX_ROWS);
    expect(sent).toHaveLength(MAX_ROWS / ROWS_PER_MESSAGE);
    expect(Math.max(...sent.map((m) => JSON.stringify(m).length))).toBeLessThan(5_000);
  }, 30_000);
});
