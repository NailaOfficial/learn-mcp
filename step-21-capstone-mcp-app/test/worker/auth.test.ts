import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { workersClientMetadataFetch } from "../../src/auth";
import { seedCompany } from "./db-seed";
import { Browser, connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

type ToolResult = {
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function tool(who: Connection, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRequest(who.token, "tools/call", { name, arguments: args }, name);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}

const text = (r: JsonRpcResponse<ToolResult>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";
const unique = (name: string) => `${name}-${crypto.randomUUID()}@example.com`;

let alice: Connection;
let bob: Connection;

beforeAll(async () => {
  alice = await connect(unique("alice"));
  bob = await connect(unique("bob"));
  // Only Alice's company gets the sample inventory; Bob's company stays empty.
  await seedCompany(alice.orgId);
});

describe("discovery and the 401 challenge", () => {
  it("/mcp without a token answers 401 and says where to find the auth server", async () => {
    const res = await mcpRequest(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("publishes protected resource metadata for /mcp", async () => {
    const res = await exports.default.fetch("http://localhost/.well-known/oauth-protected-resource/mcp", {
      headers: { host: "localhost" },
    });
    const body = (await res.json()) as { resource: string; authorization_servers: string[] };
    expect(body.resource).toBe("http://localhost/mcp");
    expect(body.authorization_servers).toEqual(["http://localhost/api/auth"]);
  });

  it("advertises CIMD first, with DCR still available as the fallback", async () => {
    const res = await exports.default.fetch("http://localhost/.well-known/oauth-authorization-server/api/auth", {
      headers: { host: "localhost" },
    });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(body.registration_endpoint).toBe("http://localhost/api/auth/oauth2/register");
    expect(body.code_challenge_methods_supported).toContain("S256");
  });
});

describe("token checks", () => {
  it("refuses a made-up token", async () => {
    const res = await mcpRequest("not-a-real-token", "tools/list");
    expect(res.status).toBe(401);
  });

  it("refuses a token whose company was edited (the signature no longer matches)", async () => {
    const [h, p, s] = alice.token.split(".") as [string, string, string];
    const claims = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/")));
    claims.org_id = bob.orgId;
    const forged = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const res = await mcpRequest(`${h}.${forged}.${s}`, "tools/list");
    expect(res.status).toBe(401);
  });

  it("refuses a token without the inventory scope with 403 insufficient_scope", async () => {
    const carol = await connect(unique("carol"), { scope: "openid profile" });
    const res = await mcpRequest(carol.token, "tools/list");
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain("insufficient_scope");
  });
});

describe("companies and roles", () => {
  it("gives every new user a personal company where they are admin", async () => {
    expect(alice.orgId).toBeTruthy();
    expect(alice.orgId).not.toBe(bob.orgId);
    const res = await tool(alice, "list_company_members");
    expect(res.result?.isError).toBeFalsy();
    const members = res.result?.structuredContent?.members as { email: string; role: string }[];
    expect(members).toEqual([expect.objectContaining({ email: alice.email, role: "admin" })]);
  });

  it("will not let a user connect for a company they don't belong to", async () => {
    await expect(connect(bob.email, { signIn: true, orgId: alice.orgId })).rejects.toThrow(/set-active failed/);
  });
});

describe("inventory data is per company", () => {
  const products = async (who: Connection, args: Record<string, unknown> = {}) => {
    const res = await tool(who, "list_products", { limit: 50, ...args });
    return res.result?.structuredContent as { products: { sku: string }[]; matching: { products: number } };
  };

  it("Alice sees her company's products; Bob's company has none", async () => {
    expect((await products(alice)).matching.products).toBe(20);
    expect((await products(bob)).matching.products).toBe(0);
  });

  it("ignores any company or user ID smuggled into tool arguments", async () => {
    expect((await products(bob, { orgId: alice.orgId, org_id: alice.orgId, userId: alice.userId })).matching.products).toBe(0);
    const po = await tool(bob, "get_purchase_order", { po_no: "PO-1001", orgId: alice.orgId });
    expect(po.result?.isError).toBe(true);
    expect(text(po)).toMatch(/No purchase order PO-1001 in your company/);
  });
});

describe("a member in someone else's company", () => {
  let bobInAlice: Connection;

  beforeAll(async () => {
    // Alice adds Bob to her company as a member (written straight to D1 here;
    // in the app this is Better Auth's invitation flow).
    await env.AUTH_DB.prepare(
      'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, \'member\', ?4)',
    )
      .bind(crypto.randomUUID(), alice.orgId, bob.userId, Date.now())
      .run();
    bobInAlice = await connect(bob.email, { signIn: true, orgId: alice.orgId });
  });

  it("gets a token for the company he chose", () => {
    expect(bobInAlice.orgId).toBe(alice.orgId);
  });

  it("gets a clear 403 from the admin-only tool", async () => {
    const res = await tool(bobInAlice, "list_company_members");
    expect(res.result?.isError).toBe(true);
    expect(text(res)).toMatch(/Forbidden \(403\).*only for company admins/);
  });

  it("as a member, reads his new company's stock (inventory data belongs to the company)", async () => {
    const res = await tool(bobInAlice, "list_products", { limit: 1 });
    expect((res.result?.structuredContent?.matching as { products: number }).products).toBe(20);
  });

  it("loses access on the very next call after being removed", async () => {
    expect((await mcpRequest(bobInAlice.token, "tools/list")).status).toBe(200);
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "organizationId" = ?1 AND "userId" = ?2')
      .bind(alice.orgId, bob.userId)
      .run();
    const res = await mcpRequest(bobInAlice.token, "tools/list");
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain("no longer a member");
  });
});

describe("role changes apply on the next call", () => {
  it("a demoted admin is refused the admin tool straight away", async () => {
    const dave = await connect(unique("dave"));
    expect((await tool(dave, "list_company_members")).result?.isError).toBeFalsy();
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1').bind(dave.userId).run();
    const res = await tool(dave, "list_company_members");
    expect(res.result?.isError).toBe(true);
  });
});

describe("password guessing", () => {
  it("rate-limits sign-in: the 6th try within a minute from one address gets 429", async () => {
    const browser = new Browser();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await browser.fetch("/api/auth/sign-in/email", {
        method: "POST",
        json: { email: alice.email, password: `wrong-password-${i}` },
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});

describe("sign-in pages and the CIMD fetch guard", () => {
  it("serves the sign-in page with a strict CSP that forbids framing", async () => {
    const res = await exports.default.fetch("http://localhost/sign-in", { headers: { host: "localhost" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("refuses to fetch client metadata from http, IP addresses or local names", async () => {
    for (const url of ["http://claude.ai/x", "https://127.0.0.1/x", "https://[::1]/x", "https://localhost/x", "https://metadata.internal/x"]) {
      await expect(Promise.resolve().then(() => workersClientMetadataFetch(url))).rejects.toThrow(/Refusing/);
    }
  });
});
