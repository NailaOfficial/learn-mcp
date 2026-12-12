import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCheckoutLink, jobsGate, limitMessage, reportUnits, verifyStripeSignature } from "../../src/billing";
import { periodOf } from "../../src/usage";
import { companyUsage } from "../../src/user-state";
import { seedCompany, setPlan } from "./db-seed";
import { PROTOCOL, connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Step 20: plans, limits and Stripe. Stripe is never called: the tests sign their own webhooks with a fake secret and
 * replace Stripe's API with a stand-in. What is proven here is OUR side: the server decides, the webhook trusts only
 * the signature and the session we recorded, and one company's plan or usage never touches another's.
 */
type R = { isError?: boolean; resultType?: string; content?: { text: string }[]; structuredContent?: Record<string, unknown>; inputRequests?: Record<string, { params?: { mode?: string; url?: string } }> };
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const text = (r: JsonRpcResponse<R>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";
const call = async (who: Connection, name: string, args: Record<string, unknown> = {}) => (await (await mcpRequest(who.token, "tools/call", { name, arguments: args }, name)).json()) as JsonRpcResponse<R>;
const planOf = async (who: Connection) => (await call(who, "get_my_plan")).result?.structuredContent as { plan: { code: string }; used: number; limit: number; plans: unknown[]; upgrade_available: boolean };
const SECRET = "whsec_test_only_0123456789abcdef";

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function sendWebhook(body: unknown, opts: { secret?: string; t?: number; header?: string | null } = {}): Promise<{ status: number; json: { result?: string; error?: string } }> {
  const raw = JSON.stringify(body);
  const t = opts.t ?? Math.floor(Date.now() / 1000);
  const header = opts.header === undefined ? `t=${t},v1=${await hmac(opts.secret ?? SECRET, `${t}.${raw}`)}` : opts.header;
  const res = await exports.default.fetch("http://localhost/stripe/webhook", { method: "POST", headers: { host: "localhost", "content-type": "application/json", ...(header ? { "stripe-signature": header } : {}) }, body: raw });
  return { status: res.status, json: (await res.json()) as { result?: string; error?: string } };
}
let n = 0;
const completed = (sessionId: string, created: number, extra: Record<string, unknown> = {}) => ({
  id: `evt_${++n}_${crypto.randomUUID()}`, type: "checkout.session.completed", created,
  data: { object: { id: sessionId, customer: "cus_test", subscription: `sub_${sessionId}`, payment_status: "paid", ...extra } },
});
const subscriptionEvent = (type: string, subId: string, created: number, status: string) => ({ id: `evt_${++n}_${crypto.randomUUID()}`, type, created, data: { object: { id: subId, status, customer: "cus_test" } } });
const now = () => Math.floor(Date.now() / 1000);

// Stripe's API, replaced. Anything else (the Worker's own calls) goes through untouched.
let sessions = 0;
const realFetch = globalThis.fetch;
function stubStripe() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
    if (url.includes("/prices")) return Response.json({ data: [{ id: "price_test_1" }] });
    if (url.includes("/checkout/sessions")) {
      const id = `cs_test_${++sessions}_${crypto.randomUUID().slice(0, 8)}`;
      return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    return Response.json({ error: { message: "unexpected" } }, { status: 404 });
  });
}
afterEach(() => vi.restoreAllMocks());

let admin: Connection;
let member: Connection;
beforeAll(async () => {
  admin = await connect(unique("bill-admin"));
  await seedCompany(admin.orgId);
  await setPlan(admin.orgId, "free");
  member = await connect(unique("bill-member"));
  await seedCompany(member.orgId);
  await setPlan(member.orgId, "free");
  await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1').bind(member.userId).run();
});

describe("the signature check", () => {
  const body = '{"id":"evt_1"}';
  it("accepts a good signature and refuses a changed body, another secret, an old timestamp, a missing or broken header", async () => {
    const t = 1_800_000_000;
    const good = `t=${t},v1=${await hmac(SECRET, `${t}.${body}`)}`;
    expect(await verifyStripeSignature(body, good, SECRET, t)).toBe(true);
    expect(await verifyStripeSignature(body + " ", good, SECRET, t)).toBe(false);
    expect(await verifyStripeSignature(body, good, "whsec_other", t)).toBe(false);
    expect(await verifyStripeSignature(body, good, SECRET, t + 301)).toBe(false); // replay of an old request
    expect(await verifyStripeSignature(body, null, SECRET, t)).toBe(false);
    expect(await verifyStripeSignature(body, "garbage", SECRET, t)).toBe(false);
    expect(await verifyStripeSignature(body, `t=${t}`, SECRET, t)).toBe(false);
  });
});

describe("plans and the limit, checked on the server for every call", () => {
  it("a new company is on Free: 150 units, and each tool call uses one", async () => {
    const who = await connect(unique("bill-new"));
    const first = await planOf(who);
    expect(first).toMatchObject({ plan: { code: "free" }, used: 0, limit: 150 });
    await call(who, "get_company_settings");
    await call(who, "get_company_settings");
    expect((await planOf(who)).used).toBe(2); // get_my_plan itself is free
  });

  it("at the limit a tool does nothing and says why; get_my_plan still works, so the company can see and fix it", async () => {
    stubStripe();
    const who = await connect(unique("bill-limit"));
    await companyUsage(who).take(periodOf(), 1000, 150);
    const refused = await call(who, "get_company_settings");
    expect(refused.result?.isError).toBe(true);
    expect(text(refused)).toMatch(/Plan limit reached.*Free plan allows 150 units a month and 150 are used.*Nothing was done/);
    expect(text(refused)).toContain("https://checkout.stripe.com/c/pay/cs_test_"); // an admin gets the payment link
    expect((await planOf(who)).used).toBe(150);
  });

  it("a member over the limit is told to ask an admin, and gets no link", async () => {
    const who = await connect(unique("bill-limit-member"));
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1').bind(who.userId).run();
    await companyUsage(who).take(periodOf(), 1000, 150);
    const refused = text(await call(who, "get_company_settings"));
    expect(refused).toContain("Only a company admin can upgrade");
    expect(refused).not.toContain("checkout.stripe.com");
  });

  it("twenty calls at once cannot go past the limit: exactly the ones that fit are done", async () => {
    stubStripe();
    const who = await connect(unique("bill-race"));
    await companyUsage(who).take(periodOf(), 1000, 140); // 10 left
    const results = await Promise.all(Array.from({ length: 20 }, () => call(who, "get_company_settings")));
    expect(results.filter((r) => !r.result?.isError).length).toBe(10);
    expect(results.filter((r) => /Plan limit reached/.test(text(r))).length).toBe(10);
    expect(await companyUsage(who).peek(periodOf())).toBe(150);
  });

  it("one company's usage never counts against another's", async () => {
    stubStripe();
    const a = await connect(unique("bill-iso-a"));
    const b = await connect(unique("bill-iso-b"));
    await companyUsage(a).take(periodOf(), 1000, 150);
    expect(await companyUsage(b).peek(periodOf())).toBe(0);
    expect(text(await call(b, "get_company_settings"))).not.toMatch(/Plan limit/);
  });

  it("the month is part of the key: last month's use doesn't count this month", async () => {
    const who = await connect(unique("bill-month"));
    await companyUsage(who).take("2020-01", 1000, 150);
    expect(await companyUsage(who).peek(periodOf())).toBe(0);
  });
});

describe("what the Free plan does not include", () => {
  it("a bulk import and a report are refused with the plan's name, before anything is confirmed or counted", async () => {
    const csv = "customer,product,quantity,order_date\nMehran Stationers,USB-C cable 1m,1,2026-11-20\n";
    const imp = await call(admin, "bulk_import_orders", { csv });
    expect(text(imp)).toMatch(/Free plan doesn't include reports and bulk imports/);
    const rep = await call(admin, "generate_sales_report", { year: 2026, months: 12 });
    expect(text(rep)).toMatch(/Free plan doesn't include reports and bulk imports/);
    expect(rep.result?.structuredContent?.confirmation_token).toBeUndefined();
  });

  it("jobsGate for a member names the admin route, not a payment link", async () => {
    expect(await jobsGate({ orgId: member.orgId, userId: member.userId, role: "member" }, 1)).toContain("Only a company admin can upgrade");
  });
});

describe("a report that uses a big share of the plan asks first, saying how much", () => {
  it("a 12-month report on Team is 300 of 3000 units: the question says so, and counts nothing until confirmed", async () => {
    const who = await connect(unique("bill-share"));
    await seedCompany(who.orgId);
    await setPlan(who.orgId, "team");
    expect(reportUnits(12)).toBe(300);
    const asked = await call(who, "generate_sales_report", { year: 2026, months: 12 });
    expect(asked.result?.isError).toBe(true);
    expect(text(asked)).toMatch(/uses 300 of your company's 3000 units for this month \(10% of the Team plan's monthly limit\)/);
    expect(await companyUsage(who).peek(periodOf())).toBe(1); // only the call itself; the report's 300 are not used until it is confirmed
  });

  it("on Business the same report is 1%: no question", async () => {
    const who = await connect(unique("bill-share-biz"));
    await seedCompany(who.orgId);
    const res = await call(who, "generate_sales_report", { year: 2026, months: 12 });
    expect(res.result?.isError).toBeFalsy();
    expect(await companyUsage(who).peek(periodOf())).toBe(1 + 300);
  });
});

describe("upgrading", () => {
  it("a member is refused (403) and no Stripe session is made", async () => {
    stubStripe();
    const res = await call(member, "upgrade_plan", { plan: "team" });
    expect(res.result?.isError).toBe(true);
    expect(text(res)).toMatch(/Forbidden \(403\)/);
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u).includes("api.stripe.com")).length).toBe(0);
  });

  it("an admin without elicitation gets a link to open outside the chat; no plan changes yet", async () => {
    stubStripe();
    const who = await connect(unique("bill-up"));
    const res = await call(who, "upgrade_plan", { plan: "team" });
    expect(res.result?.isError).toBeFalsy();
    expect(text(res)).toContain("https://checkout.stripe.com/c/pay/cs_test_");
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("a client that can open URLs gets a URL-mode elicitation (never a form for card details)", async () => {
    stubStripe();
    const who = await connect(unique("bill-url"));
    const res = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL, "mcp-method": "tools/call", "mcp-name": "upgrade_plan", authorization: `Bearer ${who.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upgrade_plan", arguments: { plan: "business" }, _meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL, "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {}, url: {} } } } } }),
    });
    const body = (await res.json()) as JsonRpcResponse<R>;
    expect(body.result?.resultType).toBe("input_required");
    const ask = Object.values(body.result?.inputRequests ?? {})[0]!;
    expect(ask.params?.mode).toBe("url");
    expect(ask.params?.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("asking for the plan the company already has is refused", async () => {
    const who = await connect(unique("bill-same"));
    await seedCompany(who.orgId); // Business
    expect(text(await call(who, "upgrade_plan", { plan: "team" }))).toMatch(/already on the business plan/);
  });
});

describe("the webhook", () => {
  it("refuses a request with no signature, a wrong signature or an old timestamp, and changes nothing", async () => {
    stubStripe();
    const who = await connect(unique("bill-hook-bad"));
    const { sessionId } = await createCheckoutLink(who, "team");
    const ev = completed(sessionId, now());
    expect((await sendWebhook(ev, { header: null })).status).toBe(400);
    expect((await sendWebhook(ev, { secret: "whsec_wrong" })).status).toBe(400);
    expect((await sendWebhook(ev, { t: now() - 3600 })).status).toBe(400);
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("a paid checkout session changes THAT company's plan, and only after the signed event", async () => {
    stubStripe();
    const who = await connect(unique("bill-hook"));
    const { sessionId } = await createCheckoutLink(who, "team");
    expect((await planOf(who)).plan.code).toBe("free"); // the link alone changes nothing
    const res = await sendWebhook(completed(sessionId, now()));
    expect(res).toMatchObject({ status: 200, json: { result: "applied" } });
    expect(await planOf(who)).toMatchObject({ plan: { code: "team" }, limit: 3000 });
  });

  it("a session recorded for company A cannot change company B's plan, even when its metadata names B", async () => {
    stubStripe();
    const a = await connect(unique("bill-a"));
    const b = await connect(unique("bill-b"));
    const { sessionId } = await createCheckoutLink(a, "business");
    const res = await sendWebhook(completed(sessionId, now(), { metadata: { org_id: b.orgId, orgId: b.orgId }, client_reference_id: b.orgId }));
    expect(res.json.result).toBe("applied");
    expect((await planOf(a)).plan.code).toBe("business");
    expect((await planOf(b)).plan.code).toBe("free");
  });

  it("a session we never made changes nothing", async () => {
    const res = await sendWebhook(completed("cs_test_never_made", now()));
    expect(res).toMatchObject({ status: 200, json: { result: "unknown_company" } });
  });

  it("an unpaid session changes nothing", async () => {
    stubStripe();
    const who = await connect(unique("bill-unpaid"));
    const { sessionId } = await createCheckoutLink(who, "team");
    expect((await sendWebhook(completed(sessionId, now(), { payment_status: "unpaid" }))).json.result).toBe("ignored_type");
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("the same event delivered twice changes the plan once (the second is a duplicate, even at the same moment)", async () => {
    stubStripe();
    const who = await connect(unique("bill-dup"));
    const { sessionId } = await createCheckoutLink(who, "team");
    const ev = completed(sessionId, now());
    const results = await Promise.all([sendWebhook(ev), sendWebhook(ev)]);
    expect(results.map((r) => r.json.result).sort()).toEqual(["applied", "duplicate"]);
    expect((await sendWebhook(ev)).json.result).toBe("duplicate");
    expect((await planOf(who)).plan.code).toBe("team");
  });

  it("an older event arriving after a newer one doesn't undo it", async () => {
    stubStripe();
    const who = await connect(unique("bill-order"));
    const { sessionId } = await createCheckoutLink(who, "team");
    const t = now();
    expect((await sendWebhook(completed(sessionId, t))).json.result).toBe("applied");
    expect((await sendWebhook(subscriptionEvent("customer.subscription.deleted", `sub_${sessionId}`, t + 100, "canceled"))).json.result).toBe("applied");
    expect((await planOf(who)).plan.code).toBe("free");
    // A late copy of an event from BEFORE the cancellation (a retry, or one that took the slow road):
    expect((await sendWebhook(completed(sessionId, t + 50))).json.result).toBe("ignored_old");
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("an older and a newer event sent at the same moment: the newer one is what is stored, in either arrival order", async () => {
    stubStripe();
    for (const newerFirst of [true, false]) {
      const who = await connect(unique(`bill-race-${newerFirst}`));
      const { sessionId } = await createCheckoutLink(who, "team");
      const t = now();
      expect((await sendWebhook(completed(sessionId, t))).json.result).toBe("applied");
      const newer = subscriptionEvent("customer.subscription.deleted", `sub_${sessionId}`, t + 100, "canceled");
      const older = subscriptionEvent("customer.subscription.updated", `sub_${sessionId}`, t + 50, "active");
      const results = await Promise.all(newerFirst ? [sendWebhook(newer), sendWebhook(older)] : [sendWebhook(older), sendWebhook(newer)]);
      // Whichever way they interleave, the cancellation (the newer event) is what the company ends up with.
      expect(results.map((r) => r.json.result)).toContain("applied");
      expect((await planOf(who)).plan.code).toBe("free");
    }
  });

  it("two different events with the same second: the one processed last wins (no promise about network order), and a repeat of either is a duplicate", async () => {
    stubStripe();
    const who = await connect(unique("bill-same-second"));
    const { sessionId } = await createCheckoutLink(who, "team");
    const t = now();
    const first = completed(sessionId, t);
    const second = subscriptionEvent("customer.subscription.deleted", `sub_${sessionId}`, t, "canceled");
    expect((await sendWebhook(first)).json.result).toBe("applied");
    expect((await sendWebhook(second)).json.result).toBe("applied");
    expect((await planOf(who)).plan.code).toBe("free");
    expect((await sendWebhook(first)).json.result).toBe("duplicate");
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("a cancelled subscription puts the company back on Free; past_due keeps the plan", async () => {
    stubStripe();
    const who = await connect(unique("bill-cancel"));
    const { sessionId } = await createCheckoutLink(who, "business");
    const t = now();
    await sendWebhook(completed(sessionId, t));
    expect((await sendWebhook(subscriptionEvent("customer.subscription.updated", `sub_${sessionId}`, t + 10, "past_due"))).json.result).toBe("applied");
    expect((await planOf(who)).plan.code).toBe("business");
    expect((await sendWebhook(subscriptionEvent("customer.subscription.updated", `sub_${sessionId}`, t + 20, "canceled"))).json.result).toBe("applied");
    expect((await planOf(who)).plan.code).toBe("free");
  });

  it("an event type we don't use is acknowledged and ignored", async () => {
    expect((await sendWebhook({ id: "evt_x", type: "invoice.created", created: now(), data: { object: { id: "in_1" } } })).json.result).toBe("ignored_type");
  });
});

describe("a cancellation while work is queued stops it at its next run-time check", () => {
  it("jobsGate is checked against Neon every time: the same company passes on Team and is refused after Free", async () => {
    const who = await connect(unique("bill-gate"));
    await seedCompany(who.orgId);
    await setPlan(who.orgId, "team");
    expect(await jobsGate({ orgId: who.orgId, userId: who.userId, role: "admin" }, 1)).toBeNull();
    await setPlan(who.orgId, "free", 2);
    expect(await jobsGate({ orgId: who.orgId, userId: who.userId, role: "admin" }, 1)).toMatch(/doesn't include/);
  });
});

describe("a listing that may not promote upgrades (SHOW_UPGRADE=false)", () => {
  it("keeps the limits but drops the upgrade tool, the prices and the link", async () => {
    stubStripe();
    const who = await connect(unique("bill-chatgpt"));
    const e = env as unknown as { SHOW_UPGRADE?: string };
    const before = e.SHOW_UPGRADE;
    e.SHOW_UPGRADE = "false";
    try {
      const tools = ((await (await mcpRequest(who.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string }[] }>).result!.tools.map((t) => t.name);
      expect(tools).toContain("get_my_plan");
      expect(tools).not.toContain("upgrade_plan");
      const plan = await planOf(who);
      expect(plan).toMatchObject({ upgrade_available: false, plans: [] });
      await companyUsage(who).take(periodOf(), 1000, 150);
      const refused = text(await call(who, "get_company_settings"));
      expect(refused).toMatch(/Plan limit reached/);
      expect(refused).toContain("Ask your company admin");
      expect(refused).not.toMatch(/checkout|upgrade_plan|stripe/i);
    } finally {
      e.SHOW_UPGRADE = before;
    }
  });

  it("limitMessage on the top plan says to contact Stockroom, with no link", () => {
    const plan = { plan: { code: "business" as const, name: "Business", monthlyUnits: 30000, priceUsdCents: 7900, backgroundJobs: true, lookupKey: "k" }, status: "active" as const };
    expect(limitMessage({ ok: false, reason: "limit", used: 30000, limit: 30000, plan, needed: 1 }, "admin", "https://x")).toContain("top plan");
  });
});
