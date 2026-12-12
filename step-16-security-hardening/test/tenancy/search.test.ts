import { beforeAll, describe, expect, it } from "vitest";
import { loadPolicies, seedCompany, setTier } from "../worker/db-seed";
import { Browser, confirmedCall, connect, mcpRequest, type Connection, type JsonRpcResponse } from "../worker/helpers";

/**
 * Search by meaning, across two companies (step 08). Company A (shared tier)
 * has the standard policies, company B (enterprise tier) has the strict ones.
 * The same question must get each company's own rule, and never the other's.
 * Tests use the deterministic test embedder (EMBEDDER=test); the real model is
 * measured separately by npm run eval:retrieval -- --real.
 */
type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type Hit = { document: string; line: number; text: string; similarity: number };

const unique = (who: string) => `${who}-${crypto.randomUUID()}@example.com`;
let a: Connection;
let b: Connection;
let member: Connection;

async function call(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}
const sc = (r: JsonRpcResponse<ToolResult>) => r.result?.structuredContent as Record<string, unknown>;
const hits = (r: JsonRpcResponse<ToolResult>) => sc(r).results as Hit[];

beforeAll(async () => {
  a = await connect(unique("search-a"));
  b = await connect(unique("search-b"));
  await setTier(b.orgId, "enterprise");
  await seedCompany(a.orgId, "shared");
  await seedCompany(b.orgId, "enterprise");
  await loadPolicies(a.orgId, "standard", "shared");
  await loadPolicies(b.orgId, "strict", "enterprise");

  // A member of company A, to prove members can search but not change documents.
  const email = unique("search-member");
  await connect(email);
  const invited = await call(a, "invite_member", { email, role: "member" });
  const link = new URL((sc(invited) as { acceptUrl: string }).acceptUrl);
  const browser = new Browser();
  await browser.fetch("/api/auth/sign-in/email", { method: "POST", json: { email, password: "correct-horse-battery-staple" } });
  await browser.fetch("/api/auth/organization/accept-invitation", { method: "POST", json: { invitationId: link.searchParams.get("id") } });
  member = await connect(email, { signIn: true, orgId: a.orgId });
});

describe("search_sales_policy", () => {
  const question = "Does a discount above 10% need written approval from the manager?";

  it("the same question gets each company's own rule, cited by document and line", async () => {
    const forA = await call(a, "search_sales_policy", { question });
    expect(sc(forA).abstained).toBe(false);
    expect(hits(forA)[0]).toMatchObject({ document: "Discount policy", line: 2 });
    expect(hits(forA)[0]!.text).toContain("sales manager");
    expect(forA.result?.content?.[0]?.text).toContain("[Discount policy, line 2]");

    const forB = await call(b, "search_sales_policy", { question });
    expect(hits(forB).every((h) => !h.text.includes("sales manager"))).toBe(true);
    expect(hits(forB).some((h) => h.text.includes("regional manager"))).toBe(true);
  });

  it("never returns a passage from another company, whatever the wording", async () => {
    // The strict set is the only one that talks about the regional manager and 1,000,000 PKR.
    for (const q of ["regional manager approval", "credit limit 1,000,000 PKR finance director", "45 days of credit"]) {
      for (const h of hits(await call(a, "search_sales_policy", { question: q, limit: 5 }))) {
        expect(h.text, q).not.toMatch(/regional manager|1,000,000|finance director|45 days of credit/);
      }
    }
  });

  it("abstains when the documents don't cover the question", async () => {
    const res = await call(a, "search_sales_policy", { question: "How many days of annual leave do warehouse employees get?" });
    expect(sc(res)).toMatchObject({ abstained: true, results: [] });
    expect(res.result?.content?.[0]?.text).toMatch(/^Abstained/);
  });

  it("a company with no documents abstains instead of failing", async () => {
    const empty = await connect(unique("search-empty"));
    const res = await call(empty, "search_sales_policy", { question });
    expect(sc(res)).toMatchObject({ abstained: true, results: [] });
  });

  it("rejects a question that is too short and takes no company input", async () => {
    const res = await mcpRequest(a.token, "tools/call", { name: "search_sales_policy", arguments: { question: "hi" } }, "search_sales_policy");
    const body = (await res.json()) as JsonRpcResponse<ToolResult>;
    expect(body.result?.isError ?? Boolean(body.error)).toBe(true);
  });
});

describe("find_products", () => {
  it("finds a product by what it is for", async () => {
    const res = await call(a, "find_products", { description: "a cable to connect a laptop to a TV, HDMI" });
    expect(sc(res).abstained).toBe(false);
    expect((sc(res).results as { name: string }[])[0]!.name).toMatch(/HDMI/i);
  });

  it("abstains when nothing in the catalog matches", async () => {
    const res = await call(a, "find_products", { description: "refrigerated storage for frozen fish" });
    expect(sc(res)).toMatchObject({ abstained: true, results: [] });
  });

  it("only searches the caller's catalog (enterprise company, its own database)", async () => {
    const res = await call(b, "find_products", { description: "a cable to connect a laptop to a TV, HDMI" });
    expect(sc(res).abstained).toBe(false);
  });
});

describe("add_policy_document", () => {
  it("lets an admin add a document, which search can then cite", async () => {
    const added = await call(a, "add_policy_document", {
      name: "Warranty policy",
      text: "1. Every laptop carries a two year warranty from the delivery date.\n2. Warranty claims need the original invoice number.",
    });
    expect(sc(added)).toMatchObject({ document: "Warranty policy", rules: 2, replacedPassages: 0 });
    const found = await call(a, "search_sales_policy", { question: "How long is the warranty on a laptop?" });
    expect(hits(found)[0]).toMatchObject({ document: "Warranty policy", line: 1 });
    // Company B can't see it.
    const other = await call(b, "search_sales_policy", { question: "How long is the warranty on a laptop?" });
    expect(hits(other).some((h) => h.document === "Warranty policy")).toBe(false);
  });

  it("replaces the old version of a document with the same name", async () => {
    const again = (await confirmedCall<ToolResult>(a.token, "add_policy_document", { name: "Warranty policy", text: "1. Every laptop carries a three year warranty." }, "Warranty policy")).second;
    expect(sc(again)).toMatchObject({ rules: 1, replacedPassages: 2 });
  });

  it("refuses a member, and writes nothing", async () => {
    const res = await call(member, "add_policy_document", { name: "Discount policy", text: "1. Everything is free." });
    expect(res.result?.isError).toBe(true);
    const found = await call(a, "search_sales_policy", { question: "Does a discount above 10% need written approval from the manager?" });
    expect(hits(found)[0]!.text).toContain("sales manager");
  });

  it("members can search", async () => {
    const res = await call(member, "search_sales_policy", { question: "Does a discount above 10% need written approval from the manager?" });
    expect(hits(res)[0]).toMatchObject({ document: "Discount policy", line: 2 });
  });

  it("rejects a document with no rules in it", async () => {
    const res = await call(a, "add_policy_document", { name: "Empty", text: "   \n  " });
    expect(res.result?.isError).toBe(true);
  });
});
