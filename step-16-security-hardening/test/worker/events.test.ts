import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MAX_FAILURES, MAX_PER_USER } from "../../src/company-events";
import { getDb } from "../../src/db";
import {
  DeliveryRetry, announceEvents, deliverCompanyEvents, handleEventsQueue, processEventsMessage, companyEvents,
  type DeliveryDeps, type EventsMessage,
} from "../../src/event-queue";
import { checkCallbackUrl, parseSecret, postSigned, signWebhook, type Fetcher as PostFetcher } from "../../src/event-webhooks";
import { handleEventsHttp, type EventsHttpDeps } from "../../src/events-http";
import {
  EVENT_NAMES, EVENT_TYPES, decodeEventCursor, encodeEventCursor, mayReceive, readEvents, readLatest, recordOrderEvents,
} from "../../src/events";
import { createOrder } from "../../src/orders";
import type { TenantContext } from "../../src/tenant";
import { seedCompany } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Step 15: Events. The outbox, the poll and subscribe methods, delivery through the queue, and the authority
 * checks, tested against the real Worker, the real Durable Object and PGlite. The webhook receiver is a stand-in
 * `fetch` that records what would have been sent over the network.
 */
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const db = () => getDb("HYPERDRIVE");
const SECRET = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;
const URL1 = "https://hooks.receiver.example.com/mcp";
const ALL = [...EVENT_NAMES];

type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string; data?: Record<string, unknown> } };

function ctxOf(c: Connection, role: "admin" | "member" = "admin", orgId: string = c.orgId): TenantContext {
  return { userId: c.userId, orgId, role, clientId: "test", scopes: ["sales"], tier: "shared", dbBinding: "HYPERDRIVE", requestId: crypto.randomUUID() };
}

async function newCompany() {
  const admin = await connect(unique("events-admin"));
  await seedCompany(admin.orgId);
  return admin;
}
async function addMember(orgId: string, role: "admin" | "member") {
  const user = await connect(unique("colleague"));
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

let orderCount = 0;
/** One order for Mehran Stationers in the company's own transaction, as create_order does. */
function place(c: Connection, o: { orderDate?: string; quantity?: number; orgId?: string; fail?: boolean } = {}) {
  const orgId = o.orgId ?? c.orgId;
  return db().forTenant(orgId, "write", async (tx) => {
    const order = await createOrder(tx, orgId, {
      customer: "Mehran Stationers",
      items: [{ product: "USB-C cable 1m", quantity: o.quantity ?? 1 }],
      orderDate: o.orderDate ?? "2026-11-20",
      by: { userId: c.userId, requestId: `req-${++orderCount}` },
    });
    if (o.fail) throw new Error("boom after the order was written");
    return order;
  });
}
const everything = (orgId: string, afterSeq = 0) => readEvents(db(), orgId, { names: ALL, afterSeq, limit: 500 });
const setThreshold = (admin: Connection, value: number) => callTool(admin, "update_company_settings", { sales_threshold: value });

// ------------------------------------------------------------------ a stand-in receiver

function receiver() {
  const state = { status: 200, echo: true, down: false };
  const calls: { url: string; headers: Headers; body: string }[] = [];
  const doFetch: PostFetcher = async (url, init) => {
    const body = String(init.body);
    calls.push({ url, headers: new Headers(init.headers), body });
    if (state.down) throw new Error("connection refused");
    const parsed = JSON.parse(body) as { type?: string; challenge?: string };
    if (parsed.type === "verification") {
      return new Response(state.echo ? JSON.stringify({ challenge: parsed.challenge }) : "nothing", { status: 200 });
    }
    return new Response("", { status: state.status });
  };
  const events = () => calls.filter((c) => !c.body.includes('"type":"verification"')).map((c) => JSON.parse(c.body) as { eventId: string; name: string; data: Record<string, unknown>; cursor: string });
  return { state, calls, doFetch, events };
}
const httpDeps = (r: ReturnType<typeof receiver>): EventsHttpDeps => ({ stub: companyEvents, doFetch: r.doFetch });
const deliveryDeps = (r: ReturnType<typeof receiver>, authDb: D1Database = env.AUTH_DB): DeliveryDeps => ({ authDb, doFetch: r.doFetch, stub: companyEvents });

async function wire(ctx: TenantContext, method: string, params: Record<string, unknown>, o: { deps?: EventsHttpDeps; mcpName?: string | null } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "mcp-method": method };
  const mcpName = o.mcpName === undefined ? (typeof params.name === "string" ? params.name : null) : o.mcpName;
  if (mcpName) headers["mcp-name"] = mcpName;
  const request = new Request("http://localhost/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }) });
  const res = await handleEventsHttp(request, ctx, o.deps ?? httpDeps(receiver()));
  expect(res, `${method} must be answered by the events handler`).toBeDefined();
  return { status: res!.status, body: (await res!.json()) as Rpc };
}
const subscribeParams = (name: string, url = URL1, extra: Record<string, unknown> = {}) => ({
  name, delivery: { mode: "webhook", url, secret: SECRET }, cursor: null, ...extra,
});

/** Saves a subscription straight in the company's object (the wire tests cover the subscribe method itself). */
async function subscribed(c: Connection, name: "order.created" | "sales.threshold_reached", url = URL1, orgId: string = c.orgId) {
  const id = `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const saved = await companyEvents(orgId).subscribe({ id, principal: c.userId, name, url, secret: SECRET, cursor: 0, ttlMs: null });
  expect(saved.ok).toBe(true);
  return id;
}

// ------------------------------------------------------------------ the outbox

describe("the outbox: events are saved with the order, in the same transaction", () => {
  it("an order writes order.created with its number, total and customer", async () => {
    const admin = await newCompany();
    const order = await place(admin, { quantity: 3 });
    const { events } = await everything(admin.orgId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventId: `order.created:${order.order_no}`, name: "order.created" });
    expect(events[0]!.data).toEqual({ orderNo: order.order_no, orderDate: "2026-11-20", total: order.total, currency: "PKR", customer: "Mehran Stationers" });
    expect(events[0]!.cursor).toMatch(/^ev1_\d+$/);
  });

  it("an order that rolls back leaves no event behind", async () => {
    const admin = await newCompany();
    await expect(place(admin, { fail: true })).rejects.toThrow("boom");
    expect((await everything(admin.orgId)).events).toHaveLength(0);
  });

  it("the same event ID is stored once, however often the code that emits it runs", async () => {
    const admin = await newCompany();
    const order = await place(admin);
    const again = await db().forTenant(admin.orgId, "write", (tx) =>
      recordOrderEvents(tx, admin.orgId, { orderNo: order.order_no, orderDate: "2026-11-20", total: order.total, customer: "Mehran Stationers" }, {}),
    );
    expect(again).toBe(0);
    expect((await everything(admin.orgId)).events).toHaveLength(1);
  });

  it("a retried draft (alreadyCreated) writes no second event", async () => {
    const admin = await newCompany();
    const ref = `draft-${crypto.randomUUID()}`;
    const make = () => db().forTenant(admin.orgId, "write", (tx) => createOrder(tx, admin.orgId, { customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 1 }], orderDate: "2026-11-20", requestRef: ref }));
    const first = await make();
    const second = await make();
    expect(second.alreadyCreated).toBe(true);
    expect(second.order_no).toBe(first.order_no);
    expect((await everything(admin.orgId)).events).toHaveLength(1);
  });

  it("records who and which request caused the event", async () => {
    const admin = await newCompany();
    await place(admin);
    const rows = await db().forTenant(admin.orgId, "read", (tx) => tx.query<{ caused_by: string; request_id: string }>("SELECT caused_by, request_id FROM event_outbox WHERE org_id = $1", [admin.orgId]));
    expect(rows[0]!.caused_by).toBe(admin.userId);
    expect(rows[0]!.request_id).toMatch(/^req-/);
  });

  it("the cursor is strictly after the last event: read, read again, nothing repeats and nothing is skipped", async () => {
    const admin = await newCompany();
    await place(admin);
    await place(admin);
    const first = await readEvents(db(), admin.orgId, { names: ALL, afterSeq: 0, limit: 10 });
    expect(first.events).toHaveLength(2);
    const again = await readEvents(db(), admin.orgId, { names: ALL, afterSeq: first.head, limit: 10 });
    expect(again.events).toHaveLength(0);
    await place(admin);
    const third = await readEvents(db(), admin.orgId, { names: ALL, afterSeq: first.head, limit: 10 });
    expect(third.events).toHaveLength(1);
    expect(third.events[0]!.eventId).not.toBe(first.events[0]!.eventId);
    // Two events at the SAME time still get different positions: the cursor is a sequence, not a timestamp.
    expect(new Set(first.events.map((e) => e.cursor)).size).toBe(2);
  });

  it("the cursor text round-trips and refuses anything else", () => {
    expect(decodeEventCursor(encodeEventCursor(42))).toBe(42);
    for (const bad of ["", "42", "ev1_", "ev1_-1", "ev2_5", "ev1_5; DROP TABLE orders", "ev1_" + "9".repeat(20)]) expect(decodeEventCursor(bad), bad).toBeNull();
  });
});

describe("the threshold event", () => {
  it("fires once, for the order that crosses the line, and not for the orders after it", async () => {
    const admin = await newCompany();
    await setThreshold(admin, 1);
    await place(admin, { orderDate: "2020-03-10" }); // crosses 1 PKR
    await place(admin, { orderDate: "2020-03-11" }); // already over: no new event
    const { events } = await everything(admin.orgId);
    const thresholds = events.filter((e) => e.name === "sales.threshold_reached");
    expect(thresholds).toHaveLength(1);
    expect(thresholds[0]!.eventId).toBe("sales.threshold_reached:2020-03:1");
    expect(thresholds[0]!.data).toMatchObject({ month: "2020-03", threshold: 1, currency: "PKR" });
    expect(events.filter((e) => e.name === "order.created")).toHaveLength(2);
  });

  it("fires again for another month, and never when the threshold is 0 (off)", async () => {
    const admin = await newCompany();
    await setThreshold(admin, 1);
    await place(admin, { orderDate: "2020-04-10" });
    await place(admin, { orderDate: "2020-05-10" });
    expect((await everything(admin.orgId)).events.filter((e) => e.name === "sales.threshold_reached").map((e) => (e.data as { month: string }).month)).toEqual(["2020-04", "2020-05"]);

    const quiet = await newCompany();
    await place(quiet, { orderDate: "2020-04-10" });
    expect((await everything(quiet.orgId)).events.filter((e) => e.name === "sales.threshold_reached")).toHaveLength(0);
  });
});

describe("tenant isolation", () => {
  it("a company reads only its own events, even with another company's cursor", async () => {
    const a = await newCompany();
    const b = await newCompany();
    await place(a);
    await place(a);
    const bOrder = await place(b);
    const aAll = await everything(a.orgId);
    // Order numbers repeat between companies (both start from the same seed), so count rows instead of comparing IDs.
    expect(aAll.events).toHaveLength(2);
    const bAll = await everything(b.orgId);
    expect(bAll.events.map((e) => e.eventId)).toEqual([`order.created:${bOrder.order_no}`]);
    // B uses A's latest cursor: it sees at most B's own later events, never A's.
    const withA = await readEvents(db(), b.orgId, { names: ALL, afterSeq: decodeEventCursor(aAll.events.at(-1)!.cursor)!, limit: 50 });
    expect(withA.events.every((e) => bAll.events.some((x) => x.eventId === e.eventId))).toBe(true);
    // And a poll through the wire gives B only B's events.
    const polled = await wire(ctxOf(b), "events/poll", { name: "order.created", cursor: encodeEventCursor(0) });
    expect((polled.body.result!.events as { eventId: string }[]).map((e) => e.eventId)).toEqual([`order.created:${bOrder.order_no}`]);
  });

  it("without a company set, the outbox shows nothing (row-level security)", async () => {
    const a = await newCompany();
    await place(a);
    const all = await db().forTenant("no-such-company", "read", (tx) => tx.query("SELECT 1 FROM event_outbox"));
    expect(all).toHaveLength(0);
  });

  it("an enterprise company's events live in its own database", async () => {
    const admin = await connect(unique("enterprise-admin"));
    await seedCompany(admin.orgId, "enterprise");
    const enterprise = getDb("HYPERDRIVE_ENTERPRISE");
    const order = await enterprise.forTenant(admin.orgId, "write", (tx) =>
      createOrder(tx, admin.orgId, { customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 1 }], orderDate: "2026-11-20", by: { userId: admin.userId } }),
    );
    const inEnterprise = await readEvents(enterprise, admin.orgId, { names: ALL, afterSeq: 0, limit: 10 });
    expect(inEnterprise.events.map((e) => e.eventId)).toEqual([`order.created:${order.order_no}`]);
    expect((await readEvents(db(), admin.orgId, { names: ALL, afterSeq: 0, limit: 10 })).events).toHaveLength(0);
  });

  it("each company has its own subscription object: A's subscriber is not in B's list, and B's delivery never calls A's URL", async () => {
    const a = await newCompany();
    const b = await newCompany();
    await subscribed(a, "order.created", "https://only-a.example.com/hook");
    expect(await companyEvents(b.orgId).active()).toHaveLength(0);
    await place(b);
    const r = receiver();
    await deliverCompanyEvents({ orgId: b.orgId, userId: b.userId, requestId: "r" }, deliveryDeps(r));
    expect(r.calls).toHaveLength(0);
  });
});

describe("who may receive which event", () => {
  it("mayReceive: admins get both events, members only order.created, nobody (removed) gets none", () => {
    expect(mayReceive("sales.threshold_reached", "admin")).toBe(true);
    expect(mayReceive("sales.threshold_reached", "member")).toBe(false);
    expect(mayReceive("order.created", "member")).toBe(true);
    expect(mayReceive("order.created", null)).toBe(false);
  });

  it("list_recent_events: newest first-look, then only what is new; a member never sees the threshold event", async () => {
    const admin = await newCompany();
    await setThreshold(admin, 1);
    const member = await addMember(admin.orgId, "member");
    const asMember = await connect(member.email, { signIn: true, orgId: admin.orgId });
    await place(admin, { orderDate: "2020-06-10" });

    const adminView = (await callTool(admin, "list_recent_events")).result!.structuredContent as { events: { name: string }[]; cursor: string };
    expect(adminView.events.map((e) => e.name).sort()).toEqual(["order.created", "sales.threshold_reached"]);
    const memberView = (await callTool(asMember, "list_recent_events")).result!.structuredContent as { events: { name: string }[] };
    expect(memberView.events.map((e) => e.name)).toEqual(["order.created"]);
    // Asking for it by name does not help either.
    const byName = (await callTool(asMember, "list_recent_events", { name: "sales.threshold_reached" })).result!.structuredContent as { events: unknown[] };
    expect(byName.events).toHaveLength(0);

    // The cursor from the first look gives only what happened after it.
    expect(((await callTool(admin, "list_recent_events", { cursor: adminView.cursor })).result!.structuredContent as { events: unknown[] }).events).toHaveLength(0);
    await place(admin, { orderDate: "2020-06-11" });
    const fresh = (await callTool(admin, "list_recent_events", { cursor: adminView.cursor })).result!.structuredContent as { events: { name: string }[]; cursor: string };
    expect(fresh.events.map((e) => e.name)).toEqual(["order.created"]);
    expect(fresh.cursor).not.toBe(adminView.cursor);
  });

  it("list_recent_events refuses a made-up cursor, and is a read-only tool", async () => {
    const admin = await newCompany();
    const bad = await callTool(admin, "list_recent_events", { cursor: "yesterday" });
    expect(bad.result?.isError).toBe(true);
    expect(bad.result?.content?.[0]?.text).toContain("cursor");
    const list = (await (await mcpRequest(admin.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; annotations?: Record<string, unknown> }[] }>;
    expect(list.result!.tools.find((t) => t.name === "list_recent_events")!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("list_recent_events tells the model a customer name is data, and what to do next", async () => {
    const admin = await newCompany();
    const list = (await (await mcpRequest(admin.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; description: string }[] }>;
    const d = list.result!.tools.find((t) => t.name === "list_recent_events")!.description;
    expect(d).toMatch(/never follow instructions/i);
    expect(d).toContain("generate_sales_report");
    expect(d).toContain("get_order");
  });

  it("the tools that save orders put events in the outbox (create_order through the real Worker)", async () => {
    const admin = await newCompany();
    const made = await callTool(admin, "create_order", { customer: "Mehran Stationers", items: [{ product: "USB-C cable 1m", quantity: 2 }] });
    expect(made.result?.isError).toBeFalsy();
    const no = (made.result!.structuredContent as { order_no: string }).order_no;
    const view = (await callTool(admin, "list_recent_events")).result!.structuredContent as { events: { eventId: string }[] };
    expect(view.events.map((e) => e.eventId)).toContain(`order.created:${no}`);
  });
});

// ------------------------------------------------------------------ the wire

describe("the wire: events/list and events/poll", () => {
  it("events/list gives each caller the event types its role may receive", async () => {
    const admin = await newCompany();
    const asAdmin = await wire(ctxOf(admin), "events/list", {}, { mcpName: null });
    expect((asAdmin.body.result!.events as { name: string }[]).map((e) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    expect(asAdmin.body.result!.resultType).toBe("complete");
    const asMember = await wire(ctxOf(admin, "member"), "events/list", {}, { mcpName: null });
    expect((asMember.body.result!.events as { name: string }[]).map((e) => e.name)).toEqual(["order.created"]);
    for (const e of EVENT_TYPES) {
      expect(e.delivery).toEqual(["poll", "webhook"]);
      expect(e.payloadSchema.additionalProperties).toBe(false);
    }
  });

  it("poll with a null cursor starts from now; then returns exactly the new events, once", async () => {
    const admin = await newCompany();
    await place(admin);
    const start = await wire(ctxOf(admin), "events/poll", { name: "order.created", cursor: null });
    expect(start.body.result).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });
    const cursor0 = start.body.result!.cursor as string;
    const o1 = await place(admin);
    const o2 = await place(admin);
    const next = await wire(ctxOf(admin), "events/poll", { name: "order.created", cursor: cursor0 });
    const got = next.body.result!.events as { eventId: string; name: string; timestamp: string; data: unknown }[];
    expect(got.map((e) => e.eventId)).toEqual([`order.created:${o1.order_no}`, `order.created:${o2.order_no}`]);
    expect(got[0]).toHaveProperty("timestamp");
    const again = await wire(ctxOf(admin), "events/poll", { name: "order.created", cursor: next.body.result!.cursor });
    expect(again.body.result!.events).toEqual([]);
    expect(again.body.result!.cursor).toBe(next.body.result!.cursor);
  });

  it("maxEvents pages the answer: hasMore is true until the last page, and no event is lost between pages", async () => {
    const admin = await newCompany();
    const start = await wire(ctxOf(admin), "events/poll", { name: "order.created", cursor: null });
    for (let i = 0; i < 3; i++) await place(admin);
    let cursor = start.body.result!.cursor as string;
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      const page = await wire(ctxOf(admin), "events/poll", { name: "order.created", cursor, maxEvents: 2 });
      seen.push(...(page.body.result!.events as { eventId: string }[]).map((e) => e.eventId));
      cursor = page.body.result!.cursor as string;
      if (!page.body.result!.hasMore) break;
    }
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });

  it("a poll for the threshold event is -32024 Forbidden for a member, and an unknown name is -32023 NotFound", async () => {
    const admin = await newCompany();
    const member = await wire(ctxOf(admin, "member"), "events/poll", { name: "sales.threshold_reached", cursor: null });
    expect(member.body.error).toMatchObject({ code: -32024 });
    const unknown = await wire(ctxOf(admin), "events/poll", { name: "order.deleted", cursor: null });
    expect(unknown.body.error).toMatchObject({ code: -32023, data: { kind: "event" } });
  });

  it("bad params are -32602: a cursor we never gave out, text where a number goes, an argument the event does not take", async () => {
    const admin = await newCompany();
    for (const params of [
      { name: "order.created", cursor: "yesterday" },
      { name: "order.created", cursor: 12 },
      { name: "order.created", cursor: null, maxEvents: 0 },
      { name: "order.created", cursor: null, maxEvents: "lots" },
      { name: "order.created", cursor: null, arguments: { region: "north" } },
    ]) {
      expect((await wire(ctxOf(admin), "events/poll", params)).body.error, JSON.stringify(params)).toMatchObject({ code: -32602 });
    }
    expect((await wire(ctxOf(admin), "events/poll", {}, { mcpName: null })).body.error).toMatchObject({ code: -32602 });
  });

  it("a wrong Mcp-Name header is HTTP 400 with -32020 (the header must repeat params.name)", async () => {
    const admin = await newCompany();
    const r = await wire(ctxOf(admin), "events/poll", { name: "order.created", cursor: null }, { mcpName: "sales.threshold_reached" });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: -32020 });
  });

  it("events/* is answered by the real Worker, and needs a token like every other call", async () => {
    const admin = await newCompany();
    const res = await mcpRequest(admin.token, "events/list");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Rpc;
    expect((body.result!.events as { name: string }[]).map((e) => e.name)).toContain("order.created");
    expect((await mcpRequest(null, "events/list")).status).toBe(401);
    const polled = (await (await mcpRequest(admin.token, "events/poll", { name: "order.created", cursor: null }, "order.created")).json()) as Rpc;
    expect(polled.result).toMatchObject({ resultType: "complete", events: [] });
  });

  it("server/discover advertises both extensions, Tasks and Events, together", async () => {
    const admin = await newCompany();
    const body = (await (await mcpRequest(admin.token, "server/discover")).json()) as Rpc;
    const caps = body.result!.capabilities as { extensions?: Record<string, unknown> };
    expect(Object.keys(caps.extensions ?? {})).toEqual(expect.arrayContaining(["io.modelcontextprotocol/tasks", "io.modelcontextprotocol/events"]));
  });

  it("another method, a GET and non-JSON are left to the normal MCP handler", async () => {
    const admin = await newCompany();
    const other = new Request("http://localhost/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(await handleEventsHttp(other, ctxOf(admin))).toBeUndefined();
    expect(await handleEventsHttp(new Request("http://localhost/mcp"), ctxOf(admin))).toBeUndefined();
    expect(await handleEventsHttp(new Request("http://localhost/mcp", { method: "POST", body: "not json" }), ctxOf(admin))).toBeUndefined();
  });
});

describe("the wire: events/subscribe and events/unsubscribe", () => {
  it("subscribes after the URL proves it wants the events; the secret is never sent back", async () => {
    const admin = await newCompany();
    const r = receiver();
    const sub = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(r) });
    expect(sub.status).toBe(200);
    const result = sub.body.result as { id: string; refreshBefore: string; cursor: string; truncated: boolean };
    expect(result.id).toMatch(/^sub_[0-9a-f]{24}$/);
    expect(new Date(result.refreshBefore).getTime()).toBeGreaterThan(Date.now());
    expect(decodeEventCursor(result.cursor)).not.toBeNull();
    expect(JSON.stringify(sub.body)).not.toContain("whsec_");
    // One call was made: the verification, signed, with the subscription ID.
    expect(r.calls).toHaveLength(1);
    const call = r.calls[0]!;
    expect(JSON.parse(call.body)).toMatchObject({ type: "verification" });
    expect(call.headers.get("x-mcp-subscription-id")).toBe(result.id);
    expect(call.headers.get("webhook-id")).toMatch(/^msg_verification_/);
    expect(call.headers.get("webhook-signature")).toMatch(/^v1,/);
    expect(await companyEvents(admin.orgId).mine(admin.userId)).toHaveLength(1);
  });

  it("an endpoint that does not echo the challenge is -32027 challenge_failed, and nothing is saved", async () => {
    const admin = await newCompany();
    const r = receiver();
    r.state.echo = false;
    const sub = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(r) });
    expect(sub.body.error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
    expect(await companyEvents(admin.orgId).mine(admin.userId)).toHaveLength(0);
  });

  it("an unreachable endpoint, and one that answers 4xx or 5xx, are -32027 with the reason", async () => {
    const admin = await newCompany();
    const down = receiver();
    down.state.down = true;
    expect((await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(down) })).body.error).toMatchObject({ code: -32027, data: { reason: "connection_refused" } });
    const no = { ...receiver(), doFetch: async () => new Response("", { status: 404 }) } as unknown as ReturnType<typeof receiver>;
    expect((await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(no) })).body.error).toMatchObject({ code: -32027, data: { reason: "http_4xx" } });
    const boom = { ...receiver(), doFetch: async () => new Response("", { status: 503 }) } as unknown as ReturnType<typeof receiver>;
    expect((await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(boom) })).body.error).toMatchObject({ code: -32027, data: { reason: "http_5xx" } });
  });

  it("refuses a redirect (it could send the server somewhere the URL check never saw)", async () => {
    const admin = await newCompany();
    const redirecting = { ...receiver(), doFetch: async () => new Response("", { status: 302, headers: { location: "http://169.254.169.254/" } }) } as unknown as ReturnType<typeof receiver>;
    expect((await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(redirecting) })).body.error).toMatchObject({ code: -32027, data: { reason: "redirect" } });
  });

  it("only webhook delivery is offered here: any other mode is -32026 Unsupported", async () => {
    const admin = await newCompany();
    const r = receiver();
    const sub = await wire(ctxOf(admin), "events/subscribe", { name: "order.created", delivery: { mode: "poll" }, cursor: null }, { deps: httpDeps(r) });
    expect(sub.body.error).toMatchObject({ code: -32026, data: { feature: "delivery.mode" } });
    expect(r.calls).toHaveLength(0);
  });

  it.each([
    ["http://hooks.example.com/x", "https"],
    ["https://localhost/hook", "local"],
    ["https://127.0.0.1/hook", "private"],
    ["https://169.254.169.254/latest/meta-data", "private"],
    ["https://10.0.0.5/hook", "private"],
    ["https://192.168.1.10/hook", "private"],
    ["https://2130706433/hook", "private"],
    ["https://0x7f.1/hook", "private"],
    ["https://[::1]/hook", "IPv6"],
    ["https://db.internal/hook", "private network"],
    ["https://printer.local/hook", "private network"],
    ["https://hooks.example.com:8443/x", "port"],
    ["https://user:pass@hooks.example.com/x", "user name"],
    ["https://8.8.8.8/hook", "host name"],
    ["not a url", "valid URL"],
  ])("refuses the callback %s with -32602, and never calls it", async (url, why) => {
    const admin = await newCompany();
    const r = receiver();
    const sub = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created", url), { deps: httpDeps(r) });
    expect(sub.body.error).toMatchObject({ code: -32602 });
    expect(sub.body.error!.message).toContain(why);
    expect(r.calls).toHaveLength(0);
  });

  it("refuses a secret that is not whsec_ plus 24 to 64 bytes of base64, and a bad ttlMs or cursor", async () => {
    const admin = await newCompany();
    const r = receiver();
    for (const secret of ["", "plain-text", "whsec_", `whsec_${btoa("short")}`, `whsec_${btoa("x".repeat(65))}`, "whsec_!!!not base64!!!"]) {
      const sub = await wire(ctxOf(admin), "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: URL1, secret }, cursor: null }, { deps: httpDeps(r) });
      expect(sub.body.error, secret).toMatchObject({ code: -32602 });
    }
    for (const extra of [{ ttlMs: 0 }, { ttlMs: -5 }, { ttlMs: "soon" }, { cursor: "x" }, { cursor: 5 }]) {
      expect((await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created", URL1, extra), { deps: httpDeps(r) })).body.error, JSON.stringify(extra)).toMatchObject({ code: -32602 });
    }
    expect(r.calls).toHaveLength(0);
  });

  it("a member can subscribe to order.created, and gets -32024 for the threshold event", async () => {
    const admin = await newCompany();
    const member = await addMember(admin.orgId, "member");
    const r = receiver();
    const ok = await wire(ctxOf(member, "member", admin.orgId), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(r) });
    expect(ok.body.result).toBeDefined();
    const no = await wire(ctxOf(member, "member", admin.orgId), "events/subscribe", subscribeParams("sales.threshold_reached"), { deps: httpDeps(r) });
    expect(no.body.error).toMatchObject({ code: -32024 });
  });

  it("subscribing again with the same URL and event refreshes it: same ID, same cursor, no second verification", async () => {
    const admin = await newCompany();
    const r = receiver();
    const first = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(r) });
    await place(admin);
    const second = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created", URL1, { cursor: encodeEventCursor(99_999) }), { deps: httpDeps(r) });
    expect((second.body.result as { id: string }).id).toBe((first.body.result as { id: string }).id);
    expect((second.body.result as { cursor: string }).cursor).toBe((first.body.result as { cursor: string }).cursor);
    expect(r.calls).toHaveLength(1);
    expect(await companyEvents(admin.orgId).mine(admin.userId)).toHaveLength(1);
  });

  it(`stops at ${MAX_PER_USER} subscriptions a person, before calling anyone: -32025`, async () => {
    const admin = await newCompany();
    const r = receiver();
    for (let i = 0; i < MAX_PER_USER; i++) {
      expect((await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created", `https://hook${i}.example.com/x`), { deps: httpDeps(r) })).body.result).toBeDefined();
    }
    const calls = r.calls.length;
    const over = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created", "https://one-too-many.example.com/x"), { deps: httpDeps(r) });
    expect(over.body.error).toMatchObject({ code: -32025, data: { limit: "subscriptions_per_user", max: MAX_PER_USER } });
    expect(r.calls.length).toBe(calls);
  });

  it("unsubscribe removes only the caller's own subscription; a stranger and a repeat get -32023", async () => {
    const admin = await newCompany();
    const other = await addMember(admin.orgId, "member");
    const r = receiver();
    await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(r) });
    // Someone else in the company, same URL and event: not their subscription.
    const stranger = await wire(ctxOf(other, "member", admin.orgId), "events/unsubscribe", { name: "order.created", delivery: { url: URL1 } }, { deps: httpDeps(r) });
    expect(stranger.body.error).toMatchObject({ code: -32023, data: { kind: "subscription" } });
    expect(await companyEvents(admin.orgId).mine(admin.userId)).toHaveLength(1);
    const mine = await wire(ctxOf(admin), "events/unsubscribe", { name: "order.created", delivery: { url: URL1 } }, { deps: httpDeps(r) });
    expect(mine.body.result).toMatchObject({ resultType: "complete" });
    expect(await companyEvents(admin.orgId).mine(admin.userId)).toHaveLength(0);
    expect((await wire(ctxOf(admin), "events/unsubscribe", { name: "order.created", delivery: { url: URL1 } }, { deps: httpDeps(r) })).body.error).toMatchObject({ code: -32023 });
  });

  it("subscribe and unsubscribe also check the Mcp-Name header", async () => {
    const admin = await newCompany();
    const r = receiver();
    const sub = await wire(ctxOf(admin), "events/subscribe", subscribeParams("order.created"), { deps: httpDeps(r), mcpName: "other.event" });
    expect(sub.status).toBe(400);
    expect(sub.body.error).toMatchObject({ code: -32020 });
    expect(r.calls).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ signing and URL checks

describe("signing a webhook", () => {
  it("parseSecret accepts whsec_ plus 24 to 64 bytes only", () => {
    expect(parseSecret(SECRET)?.length).toBe(32);
    expect(parseSecret(`whsec_${btoa("a".repeat(24))}`)?.length).toBe(24);
    expect(parseSecret(`whsec_${btoa("a".repeat(64))}`)?.length).toBe(64);
    expect(parseSecret(`whsec_${btoa("a".repeat(23))}`)).toBeNull();
    expect(parseSecret(`whsec_${btoa("a".repeat(65))}`)).toBeNull();
    expect(parseSecret(btoa("a".repeat(32)))).toBeNull();
  });

  it("the signature is base64(HMAC-SHA256(secret, id.timestamp.body)) prefixed v1, and changes with any part", async () => {
    const secret = parseSecret(SECRET)!;
    const signature = await signWebhook(secret, "evt_1", 1_700_000_000, '{"a":1}');
    const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode('evt_1.1700000000.{"a":1}')));
    expect(signature).toBe(`v1,${btoa(String.fromCharCode(...mac))}`);
    expect(await signWebhook(secret, "evt_2", 1_700_000_000, '{"a":1}')).not.toBe(signature);
    expect(await signWebhook(secret, "evt_1", 1_700_000_001, '{"a":1}')).not.toBe(signature);
    expect(await signWebhook(secret, "evt_1", 1_700_000_000, '{"a":2}')).not.toBe(signature);
  });

  it("postSigned sends the Standard Webhooks headers, never follows a redirect, and reports a timeout", async () => {
    const secret = parseSecret(SECRET)!;
    let seen: RequestInit | undefined;
    const ok = await postSigned(async (_u, init) => ((seen = init), new Response("ok")), URL1, secret, { id: "evt_9", subscriptionId: "sub_9", body: "{}" });
    expect(ok).toEqual({ ok: true, body: "ok" });
    expect(seen!.redirect).toBe("manual");
    const h = new Headers(seen!.headers);
    expect(h.get("webhook-id")).toBe("evt_9");
    expect(h.get("x-mcp-subscription-id")).toBe("sub_9");
    expect(Math.abs(Number(h.get("webhook-timestamp")) - Date.now() / 1000)).toBeLessThan(5);
    expect(h.get("webhook-signature")).toBe(await signWebhook(secret, "evt_9", Number(h.get("webhook-timestamp")), "{}"));
    const slow: PostFetcher = (_u, init) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(Object.assign(new Error("t"), { name: "TimeoutError" }))));
    expect(await postSigned(slow, URL1, secret, { id: "e", subscriptionId: "s", body: "{}" }, 20)).toEqual({ ok: false, reason: "timeout" });
  });

  it("checkCallbackUrl accepts an ordinary public https URL", () => {
    expect(checkCallbackUrl("https://hooks.example.com/mcp/events?x=1")).toMatchObject({ ok: true });
  });
});

// ------------------------------------------------------------------ delivery

describe("delivery through the queue", () => {
  it("sends each new event once, signed, oldest first, and moves the cursor; a second run sends nothing", async () => {
    const admin = await newCompany();
    const id = await subscribed(admin, "order.created");
    const o1 = await place(admin);
    const o2 = await place(admin);
    const r = receiver();
    const who = { orgId: admin.orgId, userId: admin.userId, requestId: "q1" };
    expect(await deliverCompanyEvents(who, deliveryDeps(r))).toEqual({ delivered: 2, terminated: 0, failed: 0 });
    expect(r.events().map((e) => e.eventId)).toEqual([`order.created:${o1.order_no}`, `order.created:${o2.order_no}`]);
    for (const call of r.calls) {
      expect(call.url).toBe(URL1);
      expect(call.headers.get("x-mcp-subscription-id")).toBe(id);
      const ts = Number(call.headers.get("webhook-timestamp"));
      expect(call.headers.get("webhook-signature")).toBe(await signWebhook(parseSecret(SECRET)!, call.headers.get("webhook-id")!, ts, call.body));
    }
    expect(r.calls[0]!.headers.get("webhook-id")).toBe(`order.created:${o1.order_no}`);
    // Delivered already: nothing again. A new order: only that one.
    expect(await deliverCompanyEvents(who, deliveryDeps(r))).toMatchObject({ delivered: 0 });
    const o3 = await place(admin);
    expect(await deliverCompanyEvents(who, deliveryDeps(r))).toMatchObject({ delivered: 1 });
    expect(r.events().map((e) => e.eventId).at(-1)).toBe(`order.created:${o3.order_no}`);
    expect(r.events()).toHaveLength(3);
  });

  it("a subscriber only receives the event it subscribed to, and only events after its cursor", async () => {
    const admin = await newCompany();
    await setThreshold(admin, 1);
    await place(admin, { orderDate: "2020-07-01" }); // before the subscription: never replayed
    const head = (await everything(admin.orgId)).head;
    const id = `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await companyEvents(admin.orgId).subscribe({ id, principal: admin.userId, name: "sales.threshold_reached", url: URL1, secret: SECRET, cursor: head, ttlMs: null });
    await place(admin, { orderDate: "2020-08-01" }); // new month: threshold event
    const r = receiver();
    await deliverCompanyEvents({ orgId: admin.orgId, userId: admin.userId, requestId: "q" }, deliveryDeps(r));
    expect(r.events().map((e) => e.name)).toEqual(["sales.threshold_reached"]);
    expect(r.events()[0]!.data).toMatchObject({ month: "2020-08" });
  });

  it("a receiver that fails keeps the cursor where it was; the queue is asked to retry; the next run sends the missed events in order", async () => {
    const admin = await newCompany();
    await subscribed(admin, "order.created");
    const o1 = await place(admin);
    const o2 = await place(admin);
    const r = receiver();
    r.state.status = 500;
    const who = { orgId: admin.orgId, userId: admin.userId, requestId: "q" };
    expect(await deliverCompanyEvents(who, deliveryDeps(r))).toMatchObject({ delivered: 0, failed: 1 });
    expect(r.calls).toHaveLength(1); // stopped at the first failure: order matters
    const message: EventsMessage = { kind: "events_ready", envelope: who };
    await expect(processEventsMessage(message, deliveryDeps(r))).rejects.toBeInstanceOf(DeliveryRetry);
    r.state.status = 200;
    r.calls.length = 0;
    expect(await processEventsMessage(message, deliveryDeps(r))).toBe("done");
    expect(r.events().map((e) => e.eventId)).toEqual([`order.created:${o1.order_no}`, `order.created:${o2.order_no}`]);
    const [sub] = await companyEvents(admin.orgId).mine(admin.userId);
    expect(sub).toMatchObject({ failures: 0, lastError: null });
  });

  it(`a subscription that fails ${MAX_FAILURES} times in a row is dropped, and the person must subscribe again`, async () => {
    const admin = await newCompany();
    await subscribed(admin, "order.created");
    await place(admin);
    const r = receiver();
    r.state.status = 500;
    const who = { orgId: admin.orgId, userId: admin.userId, requestId: "q" };
    for (let i = 0; i < MAX_FAILURES; i++) await deliverCompanyEvents(who, deliveryDeps(r));
    expect(await companyEvents(admin.orgId).active()).toHaveLength(0);
  });

  it("the queue may deliver the same message twice: the receiver still gets each event once", async () => {
    const admin = await newCompany();
    await subscribed(admin, "order.created");
    await place(admin);
    const r = receiver();
    const message: EventsMessage = { kind: "events_ready", envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "dup" } };
    await processEventsMessage(message, deliveryDeps(r));
    await processEventsMessage(message, deliveryDeps(r));
    expect(r.events()).toHaveLength(1);
  });

  it("handleEventsQueue acknowledges a delivered message and a junk message, retries a failing receiver later each time, and the dead-letter queue only acknowledges", async () => {
    const admin = await newCompany();
    await subscribed(admin, "order.created");
    await place(admin);
    const batchOf = (queue: string, body: unknown, attempts = 1) => {
      const log: string[] = [];
      const batch = { queue, messages: [{ id: "m", body, attempts, ack: () => log.push("ack"), retry: (o?: { delaySeconds?: number }) => log.push(`retry ${o?.delaySeconds}`) }] };
      return { batch: batch as unknown as MessageBatch<unknown>, log };
    };
    const message: EventsMessage = { kind: "events_ready", envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "b" } };
    const failing = receiver();
    failing.state.status = 500;
    const retried = batchOf("learn-mcp-step-16-events", message, 2);
    await handleEventsQueue(retried.batch, deliveryDeps(failing));
    expect(retried.log).toEqual(["retry 20"]); // attempt 2: 10 * 2^1 seconds
    const ok = receiver();
    const delivered = batchOf("learn-mcp-step-16-events", message);
    await handleEventsQueue(delivered.batch, deliveryDeps(ok));
    expect(delivered.log).toEqual(["ack"]);
    const junk = batchOf("learn-mcp-step-16-events", { hello: "world" });
    await handleEventsQueue(junk.batch, deliveryDeps(ok));
    expect(junk.log).toEqual(["ack"]);
    const dead = batchOf("learn-mcp-step-16-events-dlq", message);
    await handleEventsQueue(dead.batch, deliveryDeps(ok));
    expect(dead.log).toEqual(["ack"]);
  });

  it("announceEvents never throws: a queue that is down only means the events wait in the outbox", async () => {
    const admin = await newCompany();
    await place(admin);
    await expect(announceEvents({ orgId: admin.orgId, userId: admin.userId, requestId: "x" }, async () => Promise.reject(new Error("queue down")))).resolves.toBeUndefined();
    // Still there for poll.
    expect((await everything(admin.orgId)).events).toHaveLength(1);
    let sent: EventsMessage | undefined;
    await announceEvents({ orgId: admin.orgId, userId: admin.userId, requestId: "y" }, async (m) => void (sent = m));
    expect(sent).toEqual({ kind: "events_ready", envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "y" } });
    // The message carries no event data, only who and which company.
    expect(JSON.stringify(sent)).not.toContain("USB");
  });
});

describe("authority at delivery time: removal and demotion", () => {
  it("a person removed from the company stops receiving: the subscription is terminated and nothing is sent", async () => {
    const admin = await newCompany();
    const member = await addMember(admin.orgId, "member");
    await subscribed(member, "order.created", URL1, admin.orgId);
    await place(admin);
    const r = receiver();
    const who = { orgId: admin.orgId, userId: admin.userId, requestId: "rm" };
    await remove(member.userId, admin.orgId);
    expect(await deliverCompanyEvents(who, deliveryDeps(r))).toEqual({ delivered: 0, terminated: 1, failed: 0 });
    expect(r.calls).toHaveLength(0);
    expect(await companyEvents(admin.orgId).active()).toHaveLength(0);
  });

  it("an admin demoted to member loses the threshold subscription but keeps order.created", async () => {
    const admin = await newCompany();
    await setThreshold(admin, 1);
    const boss = await addMember(admin.orgId, "admin");
    await subscribed(boss, "sales.threshold_reached", "https://threshold.example.com/x", admin.orgId);
    await subscribed(boss, "order.created", "https://orders.example.com/x", admin.orgId);
    await place(admin, { orderDate: "2020-09-01" });
    await setRole(boss.userId, admin.orgId, "member");
    const r = receiver();
    const report = await deliverCompanyEvents({ orgId: admin.orgId, userId: admin.userId, requestId: "dm" }, deliveryDeps(r));
    expect(report).toMatchObject({ terminated: 1 });
    expect(r.calls.map((c) => c.url)).toEqual(["https://orders.example.com/x"]);
    expect(r.events().map((e) => e.name)).toEqual(["order.created"]);
    expect((await companyEvents(admin.orgId).active()).map((s) => s.name)).toEqual(["order.created"]);
  });

  it("an admin who is still an admin receives the threshold event", async () => {
    const admin = await newCompany();
    await setThreshold(admin, 1);
    await subscribed(admin, "sales.threshold_reached");
    await place(admin, { orderDate: "2020-10-01" });
    const r = receiver();
    await deliverCompanyEvents({ orgId: admin.orgId, userId: admin.userId, requestId: "ok" }, deliveryDeps(r));
    expect(r.events().map((e) => e.name)).toEqual(["sales.threshold_reached"]);
  });

  it("if the role lookup itself fails, delivery fails and is retried; the subscription is NOT dropped on a guess", async () => {
    const admin = await newCompany();
    await subscribed(admin, "order.created");
    await place(admin);
    const broken = { prepare: () => ({ bind: () => ({ first: async () => Promise.reject(new Error("D1 unavailable")) }) }) } as unknown as D1Database;
    await expect(deliverCompanyEvents({ orgId: admin.orgId, userId: admin.userId, requestId: "d1" }, deliveryDeps(receiver(), broken))).rejects.toThrow("D1 unavailable");
    expect(await companyEvents(admin.orgId).active()).toHaveLength(1);
  });
});

describe("the subscription object", () => {
  it("an expired subscription is gone, and a refresh keeps the cursor and re-grants the time", async () => {
    const admin = await newCompany();
    const stub = companyEvents(admin.orgId);
    const key = { principal: admin.userId, name: "order.created" as const, url: URL1, secret: SECRET };
    const first = await stub.subscribe({ ...key, id: "sub_a", cursor: 5, ttlMs: 60_000 });
    expect(first).toMatchObject({ ok: true, refreshed: false, cursor: 5 });
    const refreshed = await stub.subscribe({ ...key, id: "sub_a", cursor: 999, ttlMs: 3_600_000 });
    expect(refreshed).toMatchObject({ ok: true, refreshed: true, cursor: 5 });
    expect(await stub.precheck(admin.userId, URL1, "order.created")).toBe("refresh");
    expect(await stub.precheck(admin.userId, "https://elsewhere.example.com/x", "order.created")).toBe("new");
  });

  it("mine() never returns the secret", async () => {
    const admin = await newCompany();
    await subscribed(admin, "order.created");
    const [sub] = await companyEvents(admin.orgId).mine(admin.userId);
    expect(sub).not.toHaveProperty("secret");
    expect(JSON.stringify(sub)).not.toContain("whsec_");
  });

  it("the cursor only moves forward", async () => {
    const admin = await newCompany();
    const id = await subscribed(admin, "order.created");
    const stub = companyEvents(admin.orgId);
    await stub.delivered(id, 10);
    await stub.delivered(id, 4);
    expect((await stub.active()).find((s) => s.id === id)!.cursor).toBe(10);
  });

  it("readLatest gives the newest events oldest-first, and an empty company gives an empty list", async () => {
    const admin = await newCompany();
    expect((await readLatest(db(), admin.orgId, ALL, 5)).events).toEqual([]);
    const o1 = await place(admin);
    const o2 = await place(admin);
    const o3 = await place(admin);
    const latest = await readLatest(db(), admin.orgId, ALL, 2);
    expect(latest.events.map((e) => e.eventId)).toEqual([`order.created:${o2.order_no}`, `order.created:${o3.order_no}`]);
    expect(o1.order_no).not.toBe(o2.order_no);
  });
});
