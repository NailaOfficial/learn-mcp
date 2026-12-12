import { exports } from "cloudflare:workers";

/**
 * Test helpers that sign a user in the same way Claude or ChatGPT does:
 * register a client, start /oauth2/authorize, sign up on /sign-in, pick a
 * company, allow on /consent, then swap the code for an access token.
 * Everything goes through the real Worker (exports.default.fetch).
 */

const BASE = "http://localhost";
const REDIRECT = "https://client.example/callback";
export const PROTOCOL = "2026-07-28";
export const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
  "io.modelcontextprotocol/clientCapabilities": {},
};

export class Browser {
  private jar = new Map<string, string>();
  // Each test "browser" gets its own address, as Cloudflare would report it,
  // so the per-IP rate limits apply per test user rather than to the whole run.
  private ip = `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
  async fetch(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("host", "localhost");
    headers.set("origin", BASE);
    headers.set("cf-connecting-ip", this.ip);
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    const res = await exports.default.fetch(path.startsWith("http") ? path : BASE + path, {
      method: init.method ?? "GET",
      headers,
      body,
      redirect: "manual",
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      this.jar.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return res;
  }
}

/** The signed part of a redirect URL, as the sign-in pages send it back. */
function signedQuery(url: string): string {
  const p = new URL(url, BASE).searchParams;
  const names = new Set(p.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [k, v] of p) if (k === "sig" || k === "ba_param" || names.has(k)) out.append(k, v);
  return out.toString();
}

async function sha256url(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function expectJson<T>(res: Response, what: string): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { url?: string };
  if (!res.ok) throw new Error(`${what} failed: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

export type Connection = { token: string; userId: string; orgId: string; email: string };

/**
 * Signs `email` up (or in, if the account exists), picks a company (the given
 * one, or the first in the list, i.e. the personal company) and returns a
 * fresh access token for /mcp.
 */
export async function connect(email: string, opts: { orgId?: string; signIn?: boolean; scope?: string } = {}): Promise<Connection> {
  const browser = new Browser();
  const password = "correct-horse-battery-staple";

  const client = await expectJson<{ client_id: string }>(
    await browser.fetch("/api/auth/oauth2/register", {
      method: "POST",
      json: { client_name: "test client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" },
    }),
    "register",
  );

  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const authorize = new URL(BASE + "/api/auth/oauth2/authorize");
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope: opts.scope ?? "openid profile email offline_access inventory",
    state: "test",
    code_challenge: await sha256url(verifier),
    code_challenge_method: "S256",
    resource: BASE + "/mcp",
  }))
    authorize.searchParams.set(k, v);
  // A browser gets a 302 to /sign-in; a fetch() caller may get { url } as JSON.
  const authorizeRes = await browser.fetch(authorize.toString());
  let next = authorizeRes.headers.get("location") ?? (await expectJson<{ url: string }>(authorizeRes, "authorize")).url;

  let oauth_query = signedQuery(next);
  const signIn = opts.signIn
    ? await browser.fetch("/api/auth/sign-in/email", { method: "POST", json: { email, password, oauth_query } })
    : await browser.fetch("/api/auth/sign-up/email", {
        method: "POST",
        json: { name: email.split("@")[0], email, password, oauth_query },
      });
  next = (await expectJson<{ url: string }>(signIn, "sign-in")).url;

  if (new URL(next, BASE).pathname !== "/select-company") throw new Error(`expected the company picker, got ${next}`);
  oauth_query = signedQuery(next);
  const companies = await expectJson<{ id: string }[]>(await browser.fetch("/api/auth/organization/list"), "list companies");
  const orgId = opts.orgId ?? companies[0]!.id;
  await expectJson(
    await browser.fetch("/api/auth/organization/set-active", { method: "POST", json: { organizationId: orgId, oauth_query } }),
    "set-active",
  );
  next = (
    await expectJson<{ url: string }>(
      await browser.fetch("/api/auth/oauth2/continue", { method: "POST", json: { postLogin: true, oauth_query } }),
      "continue",
    )
  ).url;

  if (new URL(next, BASE).pathname === "/consent") {
    oauth_query = signedQuery(next);
    next = (
      await expectJson<{ url: string }>(
        await browser.fetch("/api/auth/oauth2/consent", { method: "POST", json: { accept: true, oauth_query } }),
        "consent",
      )
    ).url;
  }

  const code = new URL(next).searchParams.get("code");
  if (!code) throw new Error(`no code in ${next}`);
  const tokenRes = await expectJson<{ access_token: string }>(
    await browser.fetch("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: BASE + "/mcp",
      }).toString(),
    }),
    "token",
  );
  const claims = JSON.parse(atob(tokenRes.access_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as {
    sub: string;
    org_id: string;
  };
  return { token: tokenRes.access_token, userId: claims.sub, orgId: claims.org_id, email };
}

export type JsonRpcResponse<R = Record<string, unknown>> = {
  id: number;
  result?: R;
  error?: { code: number; message: string };
};

let nextId = 1;

/** One MCP request to /mcp with the given token. Returns the raw HTTP response. */
export function mcpRequest(token: string | null, method: string, params: Record<string, unknown> = {}, name?: string) {
  const headers: Record<string, string> = {
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL,
    "mcp-method": method,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (name) headers["mcp-name"] = name;
  return exports.default.fetch(BASE + "/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { ...params, _meta: META } }),
  });
}

/**
 * A tool that needs the user's confirmation, called the way a client WITHOUT elicitation does
 * (the two-call fallback): the first call returns a confirmation_token, the second sends it back with
 * what the user typed. Returns the second call's JSON-RPC response, and the first one too for tests
 * that want to look at the question.
 */
export async function confirmedCall<R = Record<string, unknown>>(token: string, name: string, args: Record<string, unknown>, typed: string) {
  const first = (await (await mcpRequest(token, "tools/call", { name, arguments: args }, name)).json()) as JsonRpcResponse<{ structuredContent?: { confirmation_token?: string } }>;
  const sealed = first.result?.structuredContent?.confirmation_token;
  if (!sealed) return { first, second: first as unknown as JsonRpcResponse<R> };
  const second = (await (await mcpRequest(token, "tools/call", { name, arguments: { ...args, confirmation_token: sealed, confirmation_text: typed } }, name)).json()) as JsonRpcResponse<R>;
  return { first, second };
}


/**
 * A normal tool call for the tests that are not about confirmation or units: it fills in the two things the
 * server now insists on, the way a user's own words would. record_stock_movement gets unit_said "none" (the user
 * gave no unit), and submit_purchase_order is approved by typing the order number, as the person would at the prompt.
 * Tests ABOUT those two rules call mcpRequest directly instead.
 */
export async function callTool<R = Record<string, unknown>>(token: string, name: string, args: Record<string, unknown> = {}): Promise<JsonRpcResponse<R>> {
  const a = name === "record_stock_movement" && args.unit_said === undefined ? { ...args, unit_said: "none" } : args;
  const first = (await (await mcpRequest(token, "tools/call", { name, arguments: a }, name)).json()) as JsonRpcResponse<R & { structuredContent?: { confirmation_token?: string } }>;
  const sealed = (first.result as { structuredContent?: { confirmation_token?: string } } | undefined)?.structuredContent?.confirmation_token;
  if (name === "submit_purchase_order" && a.confirmation_token === undefined && sealed) {
    return (await (await mcpRequest(token, "tools/call", { name, arguments: { ...a, confirmation_token: sealed, confirmation_text: a.po_no } }, name)).json()) as JsonRpcResponse<R>;
  }
  return first as unknown as JsonRpcResponse<R>;
}
