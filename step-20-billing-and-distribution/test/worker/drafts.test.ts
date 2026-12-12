import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../../src/db";
import { createOrder } from "../../src/orders";
import { tenantObjectName } from "../../src/tenant";
import { DRAFT_TTL_MS, WRITE_LIMIT, userState, type UserState } from "../../src/user-state";
import { countOrders, seedCompany } from "./db-seed";
import { confirmedCall, connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type Draft = { draftId: string; customer: string | null; items: { product: string; quantity: number }[]; status: string };

async function call(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}
const sc = (r: JsonRpcResponse<ToolResult>) => r.result?.structuredContent as Record<string, unknown>;
const text = (r: JsonRpcResponse<ToolResult>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";
const isError = (r: JsonRpcResponse<ToolResult>) => Boolean(r.result?.isError ?? r.error);
const draftOf = async (who: Connection) => (sc(await call(who, "view_draft")) as { draft: Draft | null }).draft;
const stubOf = (who: Connection) => userState(who);
// The Durable Object's own view of a user, for the tests that need to reach inside it.
const inside = <R,>(who: Connection, fn: (o: UserState, s: DurableObjectState) => R | Promise<R>) =>
  runInDurableObject(stubOf(who) as DurableObjectStub<UserState>, fn);

const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;

let me: Connection;
beforeAll(async () => {
  // Each test file signs up its own users, so each has its own UserState object and its own 20 calls.
  me = await connect(unique("drafts"));
  await seedCompany(me.orgId);
});

/** A fresh user in a fresh company, so a test starts with an empty draft and a full allowance. */
async function newUser(): Promise<Connection> {
  const who = await connect(unique("fresh"));
  await seedCompany(who.orgId);
  return who;
}

describe("the draft order, built over several calls", () => {
  it("starts empty, grows across messages, merges quantities, and removes a line", async () => {
    const who = await newUser();
    expect(await draftOf(who)).toBeNull();

    await call(who, "add_to_draft", { customer: "Mehran Stationers" });
    await call(who, "add_to_draft", { items: [{ product: "A4 copy paper (ream)", quantity: 10 }] });
    await call(who, "add_to_draft", { items: [{ product: "USB-C cable 1m", quantity: 4 }, { product: "a4 copy paper (ream)", quantity: 5 }] });

    let d = (await draftOf(who))!;
    expect(d.customer).toBe("Mehran Stationers");
    expect(d.items).toEqual([
      { product: "A4 copy paper (ream)", quantity: 15 },
      { product: "USB-C cable 1m", quantity: 4 },
    ]);

    const removed = await call(who, "add_to_draft", { remove_products: ["usb-c cable 1m"] });
    expect(isError(removed)).toBe(false);
    d = (await draftOf(who))!;
    expect(d.items).toEqual([{ product: "A4 copy paper (ream)", quantity: 15 }]);
    expect(text(await call(who, "view_draft"))).toContain("Ready: call submit_draft");
  });

  it("refuses a change that makes no sense and leaves the draft as it was", async () => {
    const who = await newUser();
    await call(who, "add_to_draft", { customer: "Mehran Stationers", items: [{ product: "Wireless mouse", quantity: 9_000 }] });
    const tooMany = await call(who, "add_to_draft", { items: [{ product: "wireless mouse", quantity: 2_000 }] });
    expect(isError(tooMany)).toBe(true);
    expect(text(tooMany)).toContain("most for one product");
    expect(isError(await call(who, "add_to_draft", { remove_products: ["Not in it"] }))).toBe(true);
    expect(isError(await call(who, "add_to_draft", {}))).toBe(true);
    expect((await draftOf(who))!.items).toEqual([{ product: "Wireless mouse", quantity: 9_000 }]);
  });

  it("keeps the draft when the object is evicted from memory", async () => {
    const who = await newUser();
    await call(who, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 2 }] });
    await evictDurableObject(stubOf(who));
    expect((await draftOf(who))!.items).toEqual([{ product: "Wireless mouse", quantity: 2 }]);
  });

  it("clear_draft throws it away", async () => {
    const who = await newUser();
    await call(who, "add_to_draft", { customer: "Quetta Corner" });
    expect(sc((await confirmedCall<ToolResult>(who.token, "clear_draft", {}, "clear")).second)).toEqual({ cleared: true });
    expect(await draftOf(who)).toBeNull();
    expect(sc(await call(who, "clear_draft"))).toEqual({ cleared: false });
  });
});

describe("submit_draft", () => {
  it("saves the order in the sales database, then clears the draft", async () => {
    const who = await newUser();
    const before = await countOrders(who.orgId, "shared");
    await call(who, "add_to_draft", { customer: "mehran stationers", items: [{ product: "A4 copy paper (ream)", quantity: 10 }, { product: "usb-c cable 1m", quantity: 4 }] });
    const r = await call(who, "submit_draft");
    expect(isError(r)).toBe(false);
    expect(sc(r)).toMatchObject({ order_no: "SO-1204", customer: "Mehran Stationers", alreadyCreated: false });
    expect(await countOrders(who.orgId, "shared")).toBe(before + 1);
    expect(await draftOf(who)).toBeNull();
    // The real order is there for the other tools.
    expect((sc(await call(who, "get_order", { order_no: "SO-1204" })) as { items: unknown[] }).items).toHaveLength(2);
    // Nothing left to submit.
    expect(text(await call(who, "submit_draft"))).toContain("no draft to submit");
  });

  it("needs a customer and a product first, and says which is missing", async () => {
    const who = await newUser();
    expect(text(await call(who, "submit_draft"))).toContain("no draft");
    await call(who, "add_to_draft", { items: [{ product: "Wireless mouse", quantity: 1 }] });
    expect(text(await call(who, "submit_draft"))).toContain("no customer");
    await confirmedCall(who.token, "clear_draft", {}, "clear");
    await call(who, "add_to_draft", { customer: "Quetta Corner" });
    expect(text(await call(who, "submit_draft"))).toContain("no products");
  });

  it("keeps the draft, open for edits, when a name is wrong", async () => {
    const who = await newUser();
    const before = await countOrders(who.orgId, "shared");
    await call(who, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "No such thing", quantity: 1 }, { product: "Wireless mouse", quantity: 1 }] });
    const r = await call(who, "submit_draft");
    expect(isError(r)).toBe(true);
    expect(text(r)).toContain('No product called "No such thing"');
    expect(await countOrders(who.orgId, "shared")).toBe(before);
    expect((await draftOf(who))!.status).toBe("editing");
    await call(who, "add_to_draft", { remove_products: ["No such thing"] });
    expect(isError(await call(who, "submit_draft"))).toBe(false);
    expect(await countOrders(who.orgId, "shared")).toBe(before + 1);
  });

  it("does not create the order twice when the first attempt saved it but the draft was not cleared", async () => {
    const who = await newUser();
    const before = await countOrders(who.orgId, "shared");
    await call(who, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 3 }] });

    // Simulate a Worker that stopped after saving: lock the draft, save the order with its ID, never clear the draft.
    const begun = await stubOf(who).beginSubmit();
    expect(begun.ok).toBe(true);
    const draft = (begun as { draft: Draft }).draft;
    const saved = await getDb("HYPERDRIVE").forTenant(who.orgId, "write", (tx) =>
      createOrder(tx, who.orgId, { customer: "Quetta Corner", items: draft.items, orderDate: "2026-12-01", requestRef: draft.draftId }),
    );
    expect(await countOrders(who.orgId, "shared")).toBe(before + 1);
    // While it is locked, edits are refused.
    expect(text(await call(who, "add_to_draft", { items: [{ product: "Wireless mouse", quantity: 1 }] }))).toContain("being submitted");

    // The retry finds the order that exists and only clears the draft.
    const r = await call(who, "submit_draft");
    expect(isError(r)).toBe(false);
    expect(sc(r)).toMatchObject({ order_no: saved.order_no, alreadyCreated: true });
    expect(await countOrders(who.orgId, "shared")).toBe(before + 1);
    expect(await draftOf(who)).toBeNull();
  });

  it("creates exactly one order when two submits arrive at the same moment", async () => {
    const who = await newUser();
    const before = await countOrders(who.orgId, "shared");
    await call(who, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 2 }] });
    const results = await Promise.all([call(who, "submit_draft"), call(who, "submit_draft"), call(who, "submit_draft")]);
    const ok = results.filter((r) => !isError(r));
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => sc(r).order_no)).size).toBe(1);
    expect(await countOrders(who.orgId, "shared")).toBe(before + 1);
  });
});

describe("the write limit: 20 calls a minute per user, exact", () => {
  it("lets exactly 20 of 30 simultaneous calls through, and tells the rest when to retry", async () => {
    const who = await newUser();
    const slots = await Promise.all(Array.from({ length: 30 }, () => stubOf(who).takeSlot()));
    expect(slots.filter((s) => s.ok)).toHaveLength(WRITE_LIMIT);
    const refused = slots.filter((s) => !s.ok);
    expect(refused).toHaveLength(10);
    for (const s of refused) {
      expect(s).toMatchObject({ reason: "rate_limited", limit: 20 });
      expect((s as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect((s as { retryAfterSeconds: number }).retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });

  it("works through the real tool: 25 simultaneous add_to_draft calls, 20 saved, 5 told to wait", async () => {
    const who = await newUser();
    const results = await Promise.all(Array.from({ length: 25 }, () => call(who, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }] })));
    expect(results.filter((r) => !isError(r))).toHaveLength(20);
    const limited = results.filter(isError);
    expect(limited).toHaveLength(5);
    expect(text(limited[0]!)).toMatch(/Rate limit reached.*Wait \d+ second/);
    expect(sc(limited[0]!)).toMatchObject({ error: "rate_limited", limit: 20 });
    // Exactly the 20 allowed calls changed the draft; reading stays free.
    expect((await draftOf(who))!.items).toEqual([{ product: "Wireless mouse", quantity: 20 }]);
  });

  it("counts every write tool, not only the draft tools, and never the read tools", async () => {
    const who = await newUser();
    for (let i = 0; i < WRITE_LIMIT; i++) expect((await stubOf(who).takeSlot()).ok).toBe(true);
    const order = await call(who, "create_order", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }] });
    expect(isError(order)).toBe(true);
    expect(text(order)).toContain("Rate limit reached");
    const playbook = await call(who, "update_company_playbook", { body: "Lead with revenue." });
    expect(text(playbook)).toContain("Rate limit reached");
    expect(isError(await call(who, "list_orders", { limit: 1 }))).toBe(false);
    expect(isError(await call(who, "view_draft"))).toBe(false);
    expect(isError(await call(who, "get_company_playbook"))).toBe(false);
  });

  it("is checked first by every tool that writes (found from the tool list, so a new write tool can't forget it)", async () => {
    const who = await newUser();
    const list = (await (await mcpRequest(who.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }>;
    const writeTools = list.result!.tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name);
    // Valid arguments for each, so a refusal can only be the limit and not the input check.
    const args: Record<string, Record<string, unknown>> = {
      add_to_draft: { customer: "Quetta Corner" },
      clear_draft: {},
      submit_draft: {},
      create_order: { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }] },
      update_company_settings: { currency: "PKR" },
      invite_member: { email: "someone@example.com", role: "member" },
      remove_member: { email: "someone@example.com" },
      add_policy_document: { name: "Refunds", text: "1. Refunds take 10 working days." },
      update_company_playbook: { body: "Lead with revenue." },
      bulk_import_orders: { csv: "customer,product,quantity\nQuetta Corner,Wireless mouse,1" },
      start_sales_report: { year: 2026 },
      generate_sales_report: { year: 2026 },
      approve_report: { run_id: "00000000-0000-0000-0000-000000000000" },
      upgrade_plan: { plan: "team" },
    };
    expect(writeTools.sort()).toEqual(Object.keys(args).sort());
    for (let i = 0; i < WRITE_LIMIT; i++) await stubOf(who).takeSlot();
    for (const name of writeTools) expect(text(await call(who, name, args[name]!)), name).toContain("Rate limit reached");
  });

  it("gives the allowance back as the window moves on", async () => {
    const who = await newUser();
    for (let i = 0; i < WRITE_LIMIT; i++) await stubOf(who).takeSlot();
    expect((await stubOf(who).takeSlot()).ok).toBe(false);
    // Make every counted call 61 seconds old, as if a minute had passed.
    await inside(who, (_o, s) => {
      s.storage.sql.exec("UPDATE calls SET at = at - 61000");
    });
    expect((await stubOf(who).takeSlot()).ok).toBe(true);
  });

  it("is per user: one user using up their calls does not slow another user in the same company", async () => {
    const a = await newUser();
    const b = await connect(unique("teammate"), { orgId: a.orgId }).catch(() => null);
    for (let i = 0; i < WRITE_LIMIT; i++) await stubOf(a).takeSlot();
    expect((await stubOf(a).takeSlot()).ok).toBe(false);
    // Another user ID in the same company has an object of its own.
    expect((await userState({ orgId: a.orgId, userId: "someone-else" }).takeSlot()).ok).toBe(true);
    void b;
  });
});

describe("every object is named from company and user", () => {
  it("builds org:<orgId>:user:<userId> and refuses names that could climb out of it", () => {
    expect(tenantObjectName({ orgId: "org1", userId: "u1" })).toBe("org:org1:user:u1");
    expect(() => tenantObjectName({ orgId: "org1:user:x", userId: "u1" })).toThrow();
    expect(() => tenantObjectName({ orgId: "org1", userId: "u1:evil" })).toThrow();
  });

  it("gives the same user ID in two companies two different objects that share nothing", async () => {
    const a = { orgId: `orgA-${crypto.randomUUID()}`, userId: "same-user-id" };
    const b = { orgId: `orgB-${crypto.randomUUID()}`, userId: "same-user-id" };
    expect(env.USER_STATE.idFromName(tenantObjectName(a)).toString()).not.toBe(env.USER_STATE.idFromName(tenantObjectName(b)).toString());

    await userState(a).edit({ customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 7 }] });
    expect(await userState(b).view()).toBeNull();
    expect((await userState(a).view())!.items).toEqual([{ product: "Wireless mouse", quantity: 7 }]);
    // And the other way: using up B's calls leaves A's untouched.
    for (let i = 0; i < WRITE_LIMIT; i++) await userState(b).takeSlot();
    expect((await userState(b).takeSlot()).ok).toBe(false);
    expect((await userState(a).takeSlot()).ok).toBe(true);
  });

  it("shows each signed-in user only their own draft", async () => {
    const a = await newUser();
    const b = await newUser();
    await call(a, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }] });
    expect(await draftOf(b)).toBeNull();
    // No tool takes a company or user ID, so there is nothing to point at someone else's draft.
    const tools = await mcpRequest(a.token, "tools/list", {});
    const list = ((await tools.json()) as JsonRpcResponse<{ tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] }>).result!.tools;
    for (const t of list.filter((x) => x.name.endsWith("_draft"))) {
      expect(Object.keys(t.inputSchema.properties ?? {}).some((k) => /org|user|tenant/i.test(k))).toBe(false);
    }
  });
});

describe("the alarm that clears forgotten drafts", () => {
  it("is set when the draft changes, and clears a draft untouched for a day", async () => {
    const who = await newUser();
    await call(who, "add_to_draft", { customer: "Quetta Corner", items: [{ product: "Wireless mouse", quantity: 1 }] });
    const when = await inside(who, (_o, s) => s.storage.getAlarm());
    expect(when).not.toBeNull();
    expect(when! - Date.now()).toBeGreaterThan(DRAFT_TTL_MS - 60_000);

    // Alarm fires early (the draft was just changed): nothing is lost, and it is set again.
    expect(await runDurableObjectAlarm(stubOf(who))).toBe(true);
    expect(await draftOf(who)).not.toBeNull();
    expect(await inside(who, (_o, s) => s.storage.getAlarm())).not.toBeNull();

    // A day without changes: the next alarm clears it, and no alarm is left.
    await inside(who, (_o, s) => {
      s.storage.sql.exec("UPDATE draft SET updated_at = updated_at - ?", DRAFT_TTL_MS + 1000);
    });
    expect(await runDurableObjectAlarm(stubOf(who))).toBe(true);
    expect(await draftOf(who)).toBeNull();
    expect(await inside(who, (_o, s) => s.storage.getAlarm())).toBeNull();
    expect(await runDurableObjectAlarm(stubOf(who))).toBe(false);
  });

  it("is pushed back each time the draft changes", async () => {
    const who = await newUser();
    await call(who, "add_to_draft", { customer: "Quetta Corner" });
    const first = (await inside(who, (_o, s) => s.storage.getAlarm()))!;
    await new Promise((r) => setTimeout(r, 20));
    await call(who, "add_to_draft", { items: [{ product: "Wireless mouse", quantity: 1 }] });
    expect((await inside(who, (_o, s) => s.storage.getAlarm()))!).toBeGreaterThan(first);
  });
});
