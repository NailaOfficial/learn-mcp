import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { workersClientMetadataFetch } from "../src/auth";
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

  it("refuses a token without the notes scope with 403 insufficient_scope", async () => {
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

describe("notes are per user", () => {
  it("one user can't list, read, delete or attach another user's note", async () => {
    const created = await tool(alice, "create_note", { title: "Alice only", body: "secret price", category: "call" });
    const id = (created.result?.structuredContent as { id: string }).id;

    const bobList = await tool(bob, "list_notes", { limit: 50 });
    expect((bobList.result?.structuredContent?.notes as { id: string }[]).map((n) => n.id)).not.toContain(id);

    expect((await tool(bob, "get_note", { id })).result?.isError).toBe(true);
    expect((await tool(bob, "delete_note", { id })).result?.isError).toBe(true);

    const read = await mcpRequest(bob.token, "resources/read", { uri: `note://${id}` }, `note://${id}`);
    expect(((await read.json()) as JsonRpcResponse).error).toBeDefined();

    // Still there for Alice.
    expect((await tool(alice, "get_note", { id })).result?.structuredContent).toMatchObject({ id, body: "secret price" });
  });

  it("ignores any company or user ID smuggled into tool arguments", async () => {
    await tool(alice, "create_note", { title: "Alice again", body: "x", category: "other" });
    const res = await tool(bob, "list_notes", { limit: 50, orgId: alice.orgId, userId: alice.userId });
    const titles = ((res.result?.structuredContent?.notes ?? []) as { title: string }[]).map((n) => n.title);
    expect(titles).not.toContain("Alice again");
  });

  it("stores keys under org:<orgId>:user:<userId>:note:", async () => {
    const created = await tool(bob, "create_note", { title: "Key check", body: "x", category: "other" });
    const id = (created.result?.structuredContent as { id: string }).id;
    expect(await env.NOTES.get(`org:${bob.orgId}:user:${bob.userId}:note:${id}`)).not.toBeNull();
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

  it("still can't see Alice's notes inside the same company", async () => {
    const created = await tool(alice, "create_note", { title: "Alice in her company", body: "x", category: "call" });
    const id = (created.result?.structuredContent as { id: string }).id;
    expect((await tool(bobInAlice, "get_note", { id })).result?.isError).toBe(true);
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
