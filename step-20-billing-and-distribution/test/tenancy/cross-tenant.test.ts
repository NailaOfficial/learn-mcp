import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey, tenantObjectName, envelope, type TenantContext } from "../../src/tenant";
import { countOrders, seedCompany, setTier } from "../worker/db-seed";
import { Browser, confirmedCall, connect, mcpRequest, type Connection, type JsonRpcResponse } from "../worker/helpers";

/**
 * The cross-tenant suite (book lessons 18.13 and 19.12). Two companies:
 *   A: shared tier, its rows in the shared database, kept apart by RLS;
 *   B: enterprise tier, its rows in its own dedicated database.
 * Each test acts as one company and tries to reach the other. Every attempt
 * must fail.
 */
type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const unique = (who: string) => `${who}-${crypto.randomUUID()}@example.com`;
let a: Connection; // admin of company A (shared)
let b: Connection; // admin of company B (enterprise)
let carol: Connection; // a member of company A, invited by A's admin

async function call(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as JsonRpcResponse<ToolResult>) : undefined, res };
}
const sc = (r: Awaited<ReturnType<typeof call>>) => r.body?.result?.structuredContent as Record<string, unknown>;
const text = (r: Awaited<ReturnType<typeof call>>) => r.body?.result?.content?.[0]?.text ?? "";
const failed = (r: Awaited<ReturnType<typeof call>>) => r.status !== 200 || Boolean(r.body?.result?.isError ?? r.body?.error);

beforeAll(async () => {
  a = await connect(unique("a-admin"));
  b = await connect(unique("b-admin"));
  // B is the enterprise customer: its rows live in the dedicated database only.
  await setTier(b.orgId, "enterprise");
  await seedCompany(a.orgId, "shared");
  await seedCompany(b.orgId, "enterprise");
  // B records an order first, so SO-1204 exists in B and not (yet) in A.
  const made = await call(b, "create_order", { customer: "Saddar Wholesale", items: [{ product: "Floor cleaner 5L", quantity: 7777 }] });
  expect(sc(made)).toMatchObject({ order_no: "SO-1204" });
});

describe("the tenant router", () => {
  it("each company reads from its own database, and only its own rows are there", async () => {
    expect((sc(await call(a, "get_company_settings")) as { tier: string }).tier).toBe("shared");
    expect((sc(await call(b, "get_company_settings")) as { tier: string }).tier).toBe("enterprise");
    expect(await countOrders(a.orgId, "shared")).toBe(203);
    expect(await countOrders(a.orgId, "enterprise")).toBe(0);
    expect(await countOrders(b.orgId, "enterprise")).toBe(204);
    expect(await countOrders(b.orgId, "shared")).toBe(0);
  });

  it("the same tool gives each company its own numbers, without knowing the tier", async () => {
    const total = async (who: Connection) => (sc(await call(who, "list_orders", { limit: 1 })) as { matching: { orders: number } }).matching.orders;
    expect(await total(a)).toBe(203);
    expect(await total(b)).toBe(204);
  });
});

describe("company A tries to reach company B, and fails", () => {
  it("a guessed order number: B's SO-1204 reads exactly like an order that doesn't exist", async () => {
    const guessed = await call(a, "get_order", { order_no: "SO-1204" });
    const missing = await call(a, "get_order", { order_no: "SO-9999" });
    expect(failed(guessed)).toBe(true);
    expect(text(guessed)).toBe("No order SO-1204 was found in your company.");
    expect(text(missing)).toBe("No order SO-9999 was found in your company.");
    expect(sc(await call(b, "get_order", { order_no: "SO-1204" }))).toMatchObject({ total: 18664800 });
  });

  it("a company ID smuggled into tool arguments is ignored", async () => {
    for (const extra of [{ orgId: b.orgId }, { org_id: b.orgId }, { company: b.orgId }, { tenant: b.orgId, userId: b.userId }]) {
      const r = await call(a, "get_order", { order_no: "SO-1204", ...extra });
      expect(failed(r)).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain("18664800");
    }
  });

  it("every tool A can call says nothing about B's order", async () => {
    for (const [name, args] of [
      ["list_orders", { limit: 50 }],
      ["get_sales_summary", { by: "customer", limit: 50 }],
      ["answer_business_question", { question: "largest_orders", limit: 50 }],
      ["describe_schema", {}],
      ["get_company_settings", {}],
      ["list_my_companies", {}],
    ] as const) {
      const r = await call(a, name, args);
      expect(failed(r), name).toBe(false);
      const all = JSON.stringify(r.body);
      expect(all, name).not.toContain("18664800");
      expect(all, name).not.toContain("7777");
      expect(all, name).not.toContain(b.orgId);
    }
  });

  it("settings are per company: A's change doesn't touch B, and A sees it at once (cache cleared)", async () => {
    expect(failed(await call(a, "update_company_settings", { currency: "USD", sales_threshold: 50000 }))).toBe(false);
    expect((sc(await call(a, "get_company_settings")) as { settings: { currency: string } }).settings.currency).toBe("USD");
    expect((sc(await call(b, "get_company_settings")) as { settings: { currency: string } }).settings.currency).toBe("PKR");
    // The cache keys start with the company, so A's entry can never be B's.
    expect(await env.CACHE.get(`org:${b.orgId}:settings`)).not.toContain("USD");
  });

  it("the only resources are the six widget files, the same for every company, with no prompts and one skills template", async () => {
    const list = async (who: Connection, method: string) => {
      const res = await mcpRequest(who.token, method);
      const body = res.status === 200 ? ((await res.json()) as JsonRpcResponse<Record<string, { uri?: string; uriTemplate?: string }[]>>) : undefined;
      return Object.values(body?.result ?? {}).find(Array.isArray) ?? [];
    };
    expect(await list(a, "prompts/list")).toEqual([]);
    // Step 10: the one template is the skills extension's skill://stockroom/{+path}. It names no company; who may read what is decided per request.
    expect((await list(a, "resources/templates/list")).map((t) => t.uriTemplate)).toEqual(["skill://stockroom/{+path}"]);
    expect((await list(b, "resources/templates/list")).map((t) => t.uriTemplate)).toEqual(["skill://stockroom/{+path}"]);
    // Step 09: widgets are static HTML files (no company data inside; it arrives through tool results).
    const uris = (await list(a, "resources/list")).map((r) => r.uri).sort();
    expect(uris).toEqual(["ui://stockroom/dashboard.html", "ui://stockroom/order-form.html", "ui://stockroom/orders.html", "ui://stockroom/plan.html", "ui://stockroom/sales-chart.html", "ui://stockroom/task-status.html"]);
    expect((await list(b, "resources/list")).map((r) => r.uri).sort()).toEqual(uris);
  });

  it("A can't connect for B's company: it isn't a member", async () => {
    await expect(connect(a.email, { signIn: true, orgId: b.orgId })).rejects.toThrow(/set-active failed/);
  });

  it("a token whose company was swapped for B's is refused (the signature no longer matches)", async () => {
    const [h, p, s] = a.token.split(".") as [string, string, string];
    const claims = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/")));
    const forged = btoa(JSON.stringify({ ...claims, org_id: b.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect((await mcpRequest(`${h}.${forged}.${s}`, "tools/list")).status).toBe(401);
  });
});

describe("a member's life: invite, member rights, removal", () => {
  beforeAll(async () => {
    const email = unique("carol");
    // Carol has her own account first.
    await connect(email);
    // A's admin invites her as a member, and gets a link to send her.
    const invited = await call(a, "invite_member", { email, role: "member" });
    expect(sc(invited)).toMatchObject({ email, role: "member", alreadyInvited: false });
    const link = new URL((sc(invited) as { acceptUrl: string }).acceptUrl);
    expect(link.pathname).toBe("/accept-invitation");
    // Carol opens the link and signs in (what the page's form does).
    const browser = new Browser();
    await browser.fetch("/api/auth/sign-in/email", { method: "POST", json: { email, password: "correct-horse-battery-staple" } });
    const joined = await browser.fetch("/api/auth/organization/accept-invitation", {
      method: "POST",
      json: { invitationId: link.searchParams.get("id") },
    });
    expect(joined.status).toBe(200);
    // She reconnects, choosing company A.
    carol = await connect(email, { signIn: true, orgId: a.orgId });
  });

  it("an invitation link is useless to anyone signed in with another email", async () => {
    const eve = unique("eve");
    await connect(eve);
    const forFrank = sc(await call(a, "invite_member", { email: unique("frank") })) as { acceptUrl: string };
    const browser = new Browser();
    await browser.fetch("/api/auth/sign-in/email", { method: "POST", json: { email: eve, password: "correct-horse-battery-staple" } });
    const res = await browser.fetch("/api/auth/organization/accept-invitation", {
      method: "POST",
      json: { invitationId: new URL(forFrank.acceptUrl).searchParams.get("id") },
    });
    expect(res.status).toBe(403);
  });

  it("a second invite for the same email returns the pending one, without a new link", async () => {
    const email = unique("gina");
    expect(sc(await call(a, "invite_member", { email }))).toMatchObject({ alreadyInvited: false });
    expect(sc(await call(a, "invite_member", { email }))).toMatchObject({ alreadyInvited: true, acceptUrl: null });
  });

  it("Carol sees A's data, lists her two companies, and is told to reconnect to switch", async () => {
    expect((sc(await call(carol, "list_orders", { limit: 1 })) as { matching: { orders: number } }).matching.orders).toBe(203);
    const mine = await call(carol, "list_my_companies");
    expect((sc(mine) as { companies: { role: string; current: boolean }[] }).companies).toHaveLength(2);
    expect(text(mine)).toContain("disconnect the Stockroom connector and connect again");
  });

  it("as a member, Carol is refused every admin tool with a clear 403", async () => {
    for (const [name, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: unique("x") }],
      ["remove_member", { email: a.email }],
      ["list_company_members", {}],
    ] as const) {
      const r = await call(carol, name, args);
      expect(failed(r), name).toBe(true);
      expect(text(r), name).toMatch(/Forbidden \(403\)/);
    }
    expect((sc(await call(a, "get_company_settings")) as { settings: { currency: string } }).settings.currency).toBe("USD");
  });

  it("the playbook skill (step 10) belongs to one company: A's members read it, B and outsiders never do, and members can't change it", async () => {
    const listed = async (who: Connection) =>
      ((await (await mcpRequest(who.token, "skills/list", {})).json()) as JsonRpcResponse<{ skills: { frontmatter: { name: string } }[]; cacheScope: string }>).result!;
    // A's admin writes A's playbook; B's admin writes B's (in B's dedicated database).
    expect(failed(await call(a, "update_company_playbook", { body: "A-ONLY-PLAYBOOK-TEXT" }))).toBe(false);
    expect(failed(await call(b, "update_company_playbook", { body: "B-ONLY-PLAYBOOK-TEXT" }))).toBe(false);
    for (const [who, mine, other] of [[a, "A-ONLY", "B-ONLY"], [carol, "A-ONLY", "B-ONLY"], [b, "B-ONLY", "A-ONLY"]] as const) {
      const res = await listed(who);
      expect(res.cacheScope).toBe("private");
      expect(res.skills.map((s) => s.frontmatter.name).sort()).toEqual(["company-playbook", "monthly-sales-review"]);
      const read = await mcpRequest(who.token, "resources/read", { uri: "skill://stockroom/company-playbook/SKILL.md" }, "skill://stockroom/company-playbook/SKILL.md");
      const body = JSON.stringify(await read.json());
      expect(body).toContain(`${mine}-PLAYBOOK-TEXT`);
      expect(body).not.toContain(`${other}-PLAYBOOK-TEXT`);
      expect(text(await call(who, "get_company_playbook"))).not.toContain(`${other}-PLAYBOOK-TEXT`);
    }
    // A member may read the playbook but not change it.
    const refused = await call(carol, "update_company_playbook", { body: "carol was here" });
    expect(failed(refused)).toBe(true);
    expect(text(refused)).toMatch(/Forbidden \(403\)/);
    expect(text(await call(a, "get_company_playbook"))).toContain("A-ONLY-PLAYBOOK-TEXT");
  });

  it("an admin can't remove themselves or the last admin", async () => {
    expect(text(await call(a, "remove_member", { email: a.email }))).toMatch(/can't remove yourself/);
  });

  it("once removed, Carol's next call is refused", async () => {
    expect(failed(await call(carol, "list_orders", { limit: 1 }))).toBe(false);
    const removed = { status: 200, res: undefined as never, body: (await confirmedCall<ToolResult>(a.token, "remove_member", { email: carol.email }, carol.email)).second };
    expect(sc(removed)).toEqual({ removed: carol.email });
    const after = await mcpRequest(carol.token, "tools/list");
    expect(after.status).toBe(403);
    expect(after.headers.get("www-authenticate")).toContain("no longer a member");
  });
});

describe("tenant helpers", () => {
  const ctx = { orgId: "org_A1", userId: "user_9" } as TenantContext;

  it("tenantKey starts every key with the company and refuses parts that could climb out", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org_A1:settings");
    expect(tenantKey(ctx, "notes", "n1")).toBe("org:org_A1:notes:n1");
    for (const bad of ["a:b", "", "../x", "x y"]) expect(() => tenantKey(ctx, bad), bad).toThrow();
    expect(() => tenantKey({ orgId: "bad:id" }, "settings")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
  });

  it("tenantObjectName names a Durable Object per user or per company", () => {
    expect(tenantObjectName(ctx)).toBe("org:org_A1:user:user_9");
    expect(tenantObjectName(ctx, "company")).toBe("org:org_A1");
    expect(() => tenantObjectName({ orgId: "org_A1", userId: "x:y" })).toThrow();
  });

  it("the envelope carries exactly the company, the user and the request", () => {
    expect(envelope({ ...ctx, requestId: "r1" } as TenantContext)).toEqual({ orgId: "org_A1", userId: "user_9", requestId: "r1" });
  });
});
