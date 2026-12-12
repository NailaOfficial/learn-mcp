import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { argsDigest } from "../../src/confirm";
import { seedCompany } from "./db-seed";
import { PROTOCOL, connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";
import { userState } from "../../src/user-state";

/**
 * Step 16: confirming what can't be undone (src/confirm.ts). Tested through the real Worker, as two
 * kinds of client: one that declares elicitation (the server returns input_required, the client shows a
 * form and retries), and one that doesn't (the two-call fallback with a sealed token).
 */
type R = { isError?: boolean; resultType?: string; content?: { text: string }[]; structuredContent?: Record<string, unknown>; inputRequests?: Record<string, { method?: string; params?: { message?: string } }>; requestState?: string };
const unique = (p: string) => `${p}-${crypto.randomUUID()}@example.com`;
const text = (r: JsonRpcResponse<R>) => r.result?.content?.[0]?.text ?? r.error?.message ?? "";

/** A tools/call from a client that declares elicitation, with the retry fields when given. */
async function elicitingCall(token: string, name: string, args: Record<string, unknown>, retry?: { requestState: string; typed: string }) {
  const params: Record<string, unknown> = {
    name,
    arguments: args,
    _meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL, "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } },
  };
  if (retry) {
    params.requestState = retry.requestState;
    params.inputResponses = { confirm: { action: "accept", content: { typed: retry.typed } } };
  }
  const res = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL, "mcp-method": "tools/call", "mcp-name": name, authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
  });
  return (await res.json()) as JsonRpcResponse<R>;
}
async function plainCall(who: Connection, name: string, args: Record<string, unknown>) {
  return (await (await mcpRequest(who.token, "tools/call", { name, arguments: args }, name)).json()) as JsonRpcResponse<R>;
}
const tokenOf = (r: JsonRpcResponse<R>) => r.result?.structuredContent?.confirmation_token as string;
const hasDraft = async (who: Connection) => Boolean(await userState(who).view());

async function withDraft(): Promise<Connection> {
  const who = await connect(unique("confirm"));
  await seedCompany(who.orgId);
  await plainCall(who, "add_to_draft", { customer: "Quetta Corner" });
  expect(await hasDraft(who)).toBe(true);
  return who;
}

describe("a client that supports elicitation", () => {
  it("is asked through input_required, with a sealed requestState, and nothing is done yet", async () => {
    const who = await withDraft();
    const first = await elicitingCall(who.token, "clear_draft", {});
    expect(first.result?.resultType).toBe("input_required");
    expect(first.result?.inputRequests?.confirm?.params?.message).toContain("type: clear");
    expect(first.result?.requestState).toMatch(/\./);
    expect(await hasDraft(who)).toBe(true);
  });

  it("goes ahead when the form comes back with the right word", async () => {
    const who = await withDraft();
    const first = await elicitingCall(who.token, "clear_draft", {});
    const second = await elicitingCall(who.token, "clear_draft", {}, { requestState: first.result!.requestState!, typed: "clear" });
    expect(second.result?.structuredContent).toEqual({ cleared: true });
    expect(await hasDraft(who)).toBe(false);
  });

  it("refuses the wrong word and does nothing", async () => {
    const who = await withDraft();
    const first = await elicitingCall(who.token, "clear_draft", {});
    const second = await elicitingCall(who.token, "clear_draft", {}, { requestState: first.result!.requestState!, typed: "yes" });
    expect(second.result?.isError).toBe(true);
    expect(text(second)).toContain('exactly "clear"');
    expect(await hasDraft(who)).toBe(true);
  });

  it("refuses a requestState that was changed", async () => {
    const who = await withDraft();
    const first = await elicitingCall(who.token, "clear_draft", {});
    const state = first.result!.requestState!;
    const forged = state.slice(0, -4) + (state.endsWith("AAAA") ? "BBBB" : "AAAA");
    const second = await elicitingCall(who.token, "clear_draft", {}, { requestState: forged, typed: "clear" });
    expect(second.result?.isError ?? Boolean(second.error)).toBe(true);
    expect(await hasDraft(who)).toBe(true);
  });

  it("refuses another user's requestState (it is bound to the company and user who started the call)", async () => {
    const owner = await withDraft();
    const other = await withDraft();
    const first = await elicitingCall(owner.token, "clear_draft", {});
    const stolen = await elicitingCall(other.token, "clear_draft", {}, { requestState: first.result!.requestState!, typed: "clear" });
    expect(stolen.result?.isError ?? Boolean(stolen.error)).toBe(true);
    expect(await hasDraft(other)).toBe(true);
    expect(await hasDraft(owner)).toBe(true);
  });
});

describe("a client without elicitation (the two-call fallback)", () => {
  it("returns a summary and a token first, and does nothing", async () => {
    const who = await withDraft();
    const first = await plainCall(who, "clear_draft", {});
    expect(first.result?.isError).toBe(true);
    expect(tokenOf(first)).toMatch(/\./);
    expect(text(first)).toContain("type exactly: clear");
    expect(await hasDraft(who)).toBe(true);
  });

  it("goes ahead with the token and the word", async () => {
    const who = await withDraft();
    const token = tokenOf(await plainCall(who, "clear_draft", {}));
    const done = await plainCall(who, "clear_draft", { confirmation_token: token, confirmation_text: "clear" });
    expect(done.result?.structuredContent).toEqual({ cleared: true });
    expect(await hasDraft(who)).toBe(false);
  });

  it("refuses the token without the word, or with the wrong one", async () => {
    const who = await withDraft();
    const token = tokenOf(await plainCall(who, "clear_draft", {}));
    const wrong = await plainCall(who, "clear_draft", { confirmation_token: token, confirmation_text: "ok" });
    expect(wrong.result?.isError).toBe(true);
    expect(await hasDraft(who)).toBe(true);
    // The token alone is just a new question: it still does nothing.
    const bare = await plainCall(who, "clear_draft", { confirmation_token: token });
    expect(bare.result?.isError).toBe(true);
    expect(await hasDraft(who)).toBe(true);
  });

  it("refuses a token minted for a different tool (add_policy_document can't reuse clear_draft's)", async () => {
    const who = await withDraft();
    const token = tokenOf(await plainCall(who, "clear_draft", {}));
    await plainCall(who, "add_policy_document", { name: "Refunds", text: "1. Refunds take 10 working days." });
    const res = await plainCall(who, "add_policy_document", { name: "Refunds", text: "1. Refunds take 10 working days.", confirmation_token: token, confirmation_text: "Refunds" });
    expect(res.result?.isError).toBe(true);
    expect(await hasDraft(who)).toBe(true);
  });

  it("refuses a token minted for different arguments (a confirmation for one document can't replace another)", async () => {
    const who = await withDraft();
    const doc = (name: string, extra: Record<string, unknown> = {}) => ({ name, text: "1. Refunds take 10 working days.", ...extra });
    await plainCall(who, "add_policy_document", doc("Refunds")); // new: no question, saved
    const token = tokenOf(await plainCall(who, "add_policy_document", doc("Refunds")));
    expect(token).toBeTruthy();
    await plainCall(who, "add_policy_document", doc("Returns"));
    const swapped = await plainCall(who, "add_policy_document", doc("Returns", { text: "1. Returns need a receipt.", confirmation_token: token, confirmation_text: "Refunds" }));
    expect(swapped.result?.isError).toBe(true);
    expect(text(swapped)).toMatch(/different action|not valid|did not match/);
  });

  it("refuses another user's token", async () => {
    const a = await withDraft();
    const b = await withDraft();
    const token = tokenOf(await plainCall(a, "clear_draft", {}));
    const res = await plainCall(b, "clear_draft", { confirmation_token: token, confirmation_text: "clear" });
    expect(res.result?.isError).toBe(true);
    expect(text(res)).toContain("not valid");
    expect(await hasDraft(b)).toBe(true);
  });

  it("a model's own `confirmed: true` is not a confirmation", async () => {
    const who = await connect(unique("flag"));
    await seedCompany(who.orgId);
    const res = await plainCall(who, "generate_sales_report", { year: 2026, months: 18, confirmed: true });
    expect(res.result?.isError).toBe(true);
    expect(text(res)).toContain("type exactly: build");
  });

  it("only asks when there is something to lose (no draft: nothing to confirm; a new document: saved at once)", async () => {
    const who = await connect(unique("nothing"));
    await seedCompany(who.orgId);
    expect((await plainCall(who, "clear_draft", {})).result?.structuredContent).toEqual({ cleared: false });
    const added = await plainCall(who, "add_policy_document", { name: "Brand new", text: "1. Something new." });
    expect(added.result?.structuredContent).toMatchObject({ document: "Brand new", replacedPassages: 0 });
  });
});

describe("the digest", () => {
  it("ignores the two confirmation fields and the order of the keys", async () => {
    const a = await argsDigest({ name: "x", text: "y" });
    expect(await argsDigest({ text: "y", name: "x", confirmation_token: "t", confirmation_text: "c" })).toBe(a);
    expect(await argsDigest({ name: "x", text: "z" })).not.toBe(a);
  });
  it("needs the signing secret", () => {
    expect((env as unknown as { REQUEST_STATE_SECRET: string }).REQUEST_STATE_SECRET.length).toBeGreaterThanOrEqual(32);
  });
});
