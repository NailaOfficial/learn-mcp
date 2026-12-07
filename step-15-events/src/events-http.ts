import { companyEvents, type DeliveryDeps } from "./event-queue";
import { MAX_PER_COMPANY, MAX_PER_USER } from "./company-events";
import { checkCallbackUrl, newChallenge, parseSecret, postSigned, type Fetcher } from "./event-webhooks";
import { EVENT_TYPES, EVENTS_EXTENSION, currentHead, decodeEventCursor, encodeEventCursor, isEventName, mayReceive, readEvents, type EventName } from "./events";
import { dbFor } from "./db";
import { checkWriteLimit } from "./server";
import type { TenantContext } from "./tenant";

/**
 * The wire side of Events (step 15), same pattern as tasks-http.ts. The SDK has no Events runtime, so
 * index.ts calls this with every authenticated POST to /mcp BEFORE the MCP handler:
 *
 *   events/list         the event types THIS caller's role may receive
 *   events/poll         "anything since cursor X?", read from the outbox (null cursor = start from now)
 *   events/subscribe    webhook delivery: URL checked, secret checked, the URL proves it wants the events
 *                       (verification challenge), then the subscription is kept in the company's object
 *   events/unsubscribe  removes the caller's own subscription
 *   anything else       returns undefined: the normal MCP handler answers
 *
 * Who is allowed, in order: the token (index.ts), the caller's current role (already looked up for this
 * request), and for every event the role list in events.ts. A name that does not exist is -32023, a name the
 * caller's role may not receive is -32024. Never a company or user ID in the params: both come from the token.
 */

const HEADER_MISMATCH = -32020;
const INVALID_PARAMS = -32602;
const NOT_FOUND = -32023;
const FORBIDDEN = -32024;
const EXHAUSTED = -32025;
const UNSUPPORTED = -32026;
const CALLBACK_ERROR = -32027;

type Rpc = { jsonrpc: "2.0"; id: unknown; method: string; params?: Record<string, unknown> };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const result = (id: unknown, body: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...body } });
const rpcError = (id: unknown, code: number, message: string, data?: unknown, status = 200) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } }, { status });

export const EVENTS_METHODS = ["events/list", "events/poll", "events/subscribe", "events/unsubscribe"] as const;
export const MAX_POLL = 100;
export const DEFAULT_POLL = 50;

export type EventsHttpDeps = Pick<DeliveryDeps, "stub"> & { doFetch: Fetcher };
const realDeps = (): EventsHttpDeps => ({ stub: companyEvents, doFetch: (url, init) => fetch(url, init) });

/** The names this caller's role may receive. */
const allowedNames = (role: TenantContext["role"]): EventName[] => EVENT_TYPES.map((t) => t.name).filter((n) => mayReceive(n, role));

/** A stable, derived subscription ID: the same person, URL and event in the same company always get the same one. */
async function subscriptionId(orgId: string, principal: string, url: string, name: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${orgId}|${principal}|${url}|${name}`));
  return `sub_${[...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Constant-time text comparison, for the verification challenge. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Returns the response, or undefined when this is not an Events request and the MCP handler should answer. */
export async function handleEventsHttp(request: Request, ctx: TenantContext, deps: EventsHttpDeps = realDeps()): Promise<Response | undefined> {
  if (request.method !== "POST") return undefined;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return undefined;
  }
  if (!isRecord(body) || typeof body.method !== "string" || !(EVENTS_METHODS as readonly string[]).includes(body.method)) return undefined;
  const rpc = body as Rpc;
  const params = isRecord(rpc.params) ? rpc.params : {};
  const fail = (code: number, message: string, data?: unknown, status = 200) => rpcError(rpc.id, code, message, data, status);

  if (rpc.method === "events/list") {
    const names = new Set(allowedNames(ctx.role));
    return result(rpc.id, { events: EVENT_TYPES.filter((t) => names.has(t.name)) });
  }

  // From here on: poll, subscribe and unsubscribe all name one event.
  const name = params.name;
  if (typeof name !== "string" || name.length === 0 || name.length > 100) return fail(INVALID_PARAMS, "Invalid params: name must be an event name from events/list.");
  // SEP-3415: the client mirrors params.name in the Mcp-Name header. A wrong value is refused; an absent one is tolerated.
  const header = request.headers.get("mcp-name");
  if (header !== null && header !== name) return fail(HEADER_MISMATCH, "Mcp-Name header does not match params.name", undefined, 400);
  if (!isEventName(name)) return fail(NOT_FOUND, "Unknown event name. Call events/list for the events you can use.", { kind: "event" });
  if (!mayReceive(name, ctx.role)) return fail(FORBIDDEN, "Your role in this company can't receive this event.");
  // Our events take no arguments: an unexpected one is a mistake the caller should hear about.
  if (params.arguments !== undefined && !(isRecord(params.arguments) && Object.keys(params.arguments).length === 0)) {
    return fail(INVALID_PARAMS, "Invalid params: this event takes no arguments.");
  }

  const db = dbFor(ctx);

  try {
    // ------------------------------------------------------------- events/poll
    if (rpc.method === "events/poll") {
      const max = params.maxEvents;
      if (max !== undefined && !(typeof max === "number" && Number.isInteger(max) && max >= 1)) return fail(INVALID_PARAMS, "Invalid params: maxEvents must be a whole number of 1 or more.");
      const limit = Math.min(MAX_POLL, typeof max === "number" ? max : DEFAULT_POLL);
      const raw = params.cursor;
      if (raw !== undefined && raw !== null && typeof raw !== "string") return fail(INVALID_PARAMS, "Invalid params: cursor must be text from an earlier result, or null.");
      if (raw === undefined || raw === null) {
        // null = start from now: nothing old is replayed, the answer is the position to poll from.
        const head = await currentHead(db, ctx.orgId);
        return result(rpc.id, { events: [], cursor: encodeEventCursor(head), truncated: false, hasMore: false, nextPollMs: 5000 });
      }
      const afterSeq = decodeEventCursor(raw);
      if (afterSeq === null) return fail(INVALID_PARAMS, "Invalid params: that cursor is not one this server gave out. Poll with null to start from now.");
      const read = await readEvents(db, ctx.orgId, { names: [name], afterSeq, limit });
      // maxAgeMs is accepted and not applied: every event after the cursor is returned, so nothing is ever cut off (truncated stays false).
      return result(rpc.id, {
        events: read.events,
        cursor: encodeEventCursor(read.head),
        truncated: false,
        hasMore: read.hasMore,
        nextPollMs: read.hasMore ? 500 : 5000,
      });
    }

    // ------------------------------------------------- subscribe, unsubscribe
    const delivery = params.delivery;
    if (!isRecord(delivery)) return fail(INVALID_PARAMS, "Invalid params: delivery is required.");
    if (rpc.method === "events/unsubscribe") {
      if (typeof delivery.url !== "string") return fail(INVALID_PARAMS, "Invalid params: delivery.url is required.");
      const removed = await deps.stub(ctx.orgId).unsubscribe(ctx.userId, delivery.url, name);
      return removed ? result(rpc.id, {}) : fail(NOT_FOUND, "You have no subscription with that URL for this event.", { kind: "subscription" });
    }

    // events/subscribe
    if (delivery.mode !== "webhook") return fail(UNSUPPORTED, "This server delivers by webhook for subscriptions. Poll with events/poll instead.", { feature: "delivery.mode", offered: ["webhook"] });
    if (typeof delivery.url !== "string") return fail(INVALID_PARAMS, "Invalid params: delivery.url is required.");
    const checked = checkCallbackUrl(delivery.url);
    if (!checked.ok) return fail(INVALID_PARAMS, `Invalid params: ${checked.reason}`);
    const url = checked.url.toString();
    if (typeof delivery.secret !== "string" || !parseSecret(delivery.secret)) {
      return fail(INVALID_PARAMS, "Invalid params: delivery.secret must be whsec_ followed by base64 of 24 to 64 random bytes.");
    }
    const secretBytes = parseSecret(delivery.secret)!;
    const ttl = params.ttlMs;
    if (ttl !== undefined && ttl !== null && !(typeof ttl === "number" && Number.isInteger(ttl) && ttl > 0)) return fail(INVALID_PARAMS, "Invalid params: ttlMs must be a positive whole number of milliseconds, or null.");
    const rawCursor = params.cursor;
    if (rawCursor !== undefined && rawCursor !== null && typeof rawCursor !== "string") return fail(INVALID_PARAMS, "Invalid params: cursor must be text from an earlier result, or null.");
    let startAt: number | null = null;
    if (typeof rawCursor === "string") {
      startAt = decodeEventCursor(rawCursor);
      if (startAt === null) return fail(INVALID_PARAMS, "Invalid params: that cursor is not one this server gave out.");
    }

    const limited = await checkWriteLimit(ctx);
    if (limited) return fail(EXHAUSTED, "Too many write calls this minute. Wait and try again.", { limit: "write_calls_per_minute", max: limited.structuredContent.limit });

    const company = deps.stub(ctx.orgId);
    const status = await company.precheck(ctx.userId, url, name);
    if (status === "user_limit") return fail(EXHAUSTED, `You can have ${MAX_PER_USER} subscriptions at most. Unsubscribe from one first.`, { limit: "subscriptions_per_user", max: MAX_PER_USER });
    if (status === "company_limit") return fail(EXHAUSTED, `Your company has reached ${MAX_PER_COMPANY} subscriptions.`, { limit: "subscriptions_per_company", max: MAX_PER_COMPANY });

    const id = await subscriptionId(ctx.orgId, ctx.userId, url, name);
    if (status === "new") {
      // The verification handshake: the server only starts sending to a URL that proves it wants to hear from us.
      const challenge = newChallenge();
      const sent = await postSigned(deps.doFetch, url, secretBytes, {
        id: `msg_verification_${newChallenge().slice(0, 12)}`,
        subscriptionId: id,
        body: JSON.stringify({ type: "verification", challenge }),
      });
      if (!sent.ok) return fail(CALLBACK_ERROR, "The callback URL could not be verified.", { reason: sent.reason });
      let echoed = "";
      try {
        const parsed: unknown = JSON.parse(sent.body);
        if (isRecord(parsed) && typeof parsed.challenge === "string") echoed = parsed.challenge;
      } catch {
        /* not JSON: fails below */
      }
      if (!sameText(echoed, challenge)) return fail(CALLBACK_ERROR, "The callback URL answered, but did not return the challenge.", { reason: "challenge_failed" });
    }
    const cursor = startAt ?? (await currentHead(db, ctx.orgId));
    const saved = await company.subscribe({ id, principal: ctx.userId, name, url, secret: delivery.secret, cursor, ttlMs: ttl as number | null | undefined });
    if (!saved.ok) {
      const company_ = saved.reason === "company_limit";
      return fail(EXHAUSTED, company_ ? `Your company has reached ${MAX_PER_COMPANY} subscriptions.` : `You can have ${MAX_PER_USER} subscriptions at most.`, {
        limit: company_ ? "subscriptions_per_company" : "subscriptions_per_user",
        max: company_ ? MAX_PER_COMPANY : MAX_PER_USER,
      });
    }
    return result(rpc.id, { id: saved.id, refreshBefore: saved.refreshBefore, cursor: encodeEventCursor(saved.cursor), truncated: false });
  } catch (error) {
    console.error("events request failed", { method: rpc.method, orgId: ctx.orgId, name: (error as Error).name });
    return fail(-32603, "Events could not be read just now. Try again in a moment.");
  }
}

export { EVENTS_EXTENSION };
