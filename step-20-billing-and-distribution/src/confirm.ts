import { env } from "cloudflare:workers";
import { CLIENT_CAPABILITIES_META_KEY, acceptedContent, createRequestStateCodec, inputRequired, type InputRequiredResult, type RequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { recordAudit } from "./audit";
import type { Db } from "./db";
import type { TenantContext } from "./tenant";

/**
 * Step 16: confirming a destructive or irreversible action.
 *
 * A model can be steered by text in a tool result, so "the model said the user agreed" is not
 * proof. For each tool that can't be undone (remove a member, replace a policy document, throw away a
 * draft, import many orders, publish a report, build a large report) the server itself asks the
 * USER, and it will not act until the answer comes back through a channel the model cannot forge.
 *
 * Two ways, one rule:
 *
 *  1. The client supports elicitation (declares it in its per-request capabilities): the tool
 *     returns input_required with a form that says exactly what will happen and asks the person to type
 *     a word (the member's email, the document's name, "clear", "import", "publish", "build"). The
 *     client shows the form to the person, then retries the same call with their answer and the
 *     server's requestState.
 *  2. The client does not support elicitation: the first call returns a summary and a sealed
 *     confirmation_token. The second call must send back the token AND the word. This is weaker (a
 *     model could pass both without asking), and the tool description says so; it is a fallback.
 *
 * requestState and the token are the SAME sealed value (HMAC-SHA256, createRequestStateCodec). The
 * client holds it and could change it, so the server signs it and checks four things when it
 * returns: the signature, the expiry (5 minutes), the binding (the company and user who started
 * the call: another user's, or another company's, is refused) and, in OUR code, that it was minted
 * for THIS tool with THESE arguments (a digest of them), so a confirmation for one member can't be
 * replayed to remove another.
 */

export const CONFIRM_TTL_SECONDS = 300;

/** What the sealed state carries. Signed, not encrypted: the client can read it, so it holds nothing secret. */
export type ConfirmState = { tool: string; args: string; expect: string };

/** The key is a Wrangler secret (REQUEST_STATE_SECRET, 32 bytes or more). Without it the server refuses to build the codec. */
function key(): string {
  const secret = (env as unknown as { REQUEST_STATE_SECRET?: string }).REQUEST_STATE_SECRET;
  if (!secret || secret.length < 32) throw new Error("REQUEST_STATE_SECRET is not set (32 characters or more)");
  return secret;
}

/**
 * The codec for ONE request. What our bind function puts in: the company ID and the user ID of the
 * verified token (never anything from tool input). createRequestStateCodec stores it only as a keyed
 * HMAC tag, so the IDs are not visible in the wire value. Anything else it should bind (the tool and
 * the arguments) goes in the payload and is checked by `confirm` below, because the codec binds only
 * what we hand it.
 */
export function confirmationCodec(who: Pick<TenantContext, "orgId" | "userId">): RequestStateCodec<ConfirmState> {
  return createRequestStateCodec<ConfirmState>({
    key: key(),
    ttlSeconds: CONFIRM_TTL_SECONDS,
    bind: () => `${who.orgId}\u0000${who.userId}`,
  });
}

/** A stable digest of a call's arguments, without the two confirmation fields, so "the same call" means the same digest. */
export async function argsDigest(args: Record<string, unknown>): Promise<string> {
  const { confirmation_token: _t, confirmation_text: _x, ...rest } = args;
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The two extra fields every confirmed tool accepts. Add them to the tool's input schema. */
export const ConfirmFields = {
  confirmation_token: z.string().min(20).max(2000).optional().describe("Only for clients that cannot show a confirmation form: the confirmation_token from the first call. Send it only after the user has said yes."),
  confirmation_text: z.string().min(1).max(200).optional().describe("Only with confirmation_token: the exact word the user was asked to type."),
};

/** Did this request's client declare elicitation? Read from the per-request capabilities the SDK already parsed. */
function clientCanElicit(extra: ServerContext): boolean {
  const caps = (extra.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
  return Boolean(caps?.elicitation);
}

/** Step 20: can this client open a URL for the person (URL-mode elicitation)? Payment pages need it. */
export function clientCanElicitUrl(extra: ServerContext): boolean {
  const caps = (extra.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { url?: unknown } } | undefined;
  return caps?.elicitation?.url !== undefined;
}

const Answer = z.object({ typed: z.string().max(200) });

type ToolText = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
export type ConfirmResult = { proceed: true } | { proceed: false; result: ToolText | InputRequiredResult };

const refusal = (text: string): ToolText => ({ isError: true, content: [{ type: "text", text }] });

export type ConfirmRequest = {
  who: TenantContext;
  db: Db;
  /** The handler's second argument: carries the verified requestState and the client's answers. */
  extra: ServerContext;
  tool: string;
  /** The tool's arguments, as received. */
  args: Record<string, unknown>;
  /** One or two plain sentences saying exactly what will happen. */
  summary: string;
  /** The word the person must type. */
  expect: string;
};

/**
 * Call after the tool's own checks (role, input, "does it exist") and before the action. Returns
 * { proceed: true } when a valid confirmation came back, or the result to return instead.
 */
export async function confirm(r: ConfirmRequest): Promise<ConfirmResult> {
  const codec = confirmationCodec(r.who);
  const digest = await argsDigest(r.args);
  const token = typeof r.args.confirmation_token === "string" ? r.args.confirmation_token : undefined;
  const text = typeof r.args.confirmation_text === "string" ? r.args.confirmation_text : undefined;

  // The state the SDK already verified (signature, expiry, binding) for an elicitation retry, or the token for the fallback.
  let state = r.extra.mcpReq.requestState<ConfirmState>();
  let typed: string | undefined;
  if (state) {
    typed = acceptedContent(r.extra.mcpReq.inputResponses, "confirm", Answer)?.typed;
  } else if (token) {
    try {
      state = await codec.verify(token, r.extra);
    } catch {
      await recordAudit(r.db, r.who, r.tool, "refused_invalid");
      return { proceed: false, result: refusal("That confirmation is not valid: it was changed, it has expired, or it belongs to someone else. Nothing was done. Call the tool again to start over.") };
    }
    typed = text;
  }

  if (state) {
    if (state.tool !== r.tool || state.args !== digest) {
      await recordAudit(r.db, r.who, r.tool, "refused_changed");
      return { proceed: false, result: refusal("That confirmation was given for a different action or different details. Nothing was done. Call the tool again to start over.") };
    }
    if (typed !== undefined) {
      if (typed.trim() !== state.expect) {
        await recordAudit(r.db, r.who, r.tool, "refused_mismatch");
        return { proceed: false, result: refusal(`The confirmation did not match: it must be exactly "${state.expect}". Nothing was done.`) };
      }
      await recordAudit(r.db, r.who, r.tool, "confirmed", r.expect.slice(0, 120));
      return { proceed: true };
    }
    // A valid state but no answer yet (the client retried without one): ask again below.
  }

  // Ask. A fresh sealed state for this exact call.
  const sealed = await codec.mint({ tool: r.tool, args: digest, expect: r.expect }, r.extra);
  await recordAudit(r.db, r.who, r.tool, "asked", r.expect.slice(0, 120));
  if (clientCanElicit(r.extra)) {
    return {
      proceed: false,
      result: inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: `${r.summary} This can't be undone. To go ahead, type: ${r.expect}`,
            requestedSchema: z.object({ typed: z.string().max(200).describe(`Type ${r.expect} to confirm`) }),
          }),
        },
        requestState: sealed,
      }),
    };
  }
  return {
    proceed: false,
    // isError so the tool's outputSchema is not applied to this "not done yet" answer; the token is in the text too.
    result: {
      isError: true,
      content: [
        {
          type: "text",
          text:
            `${r.summary} This can't be undone, so it needs the user's confirmation. Nothing was done yet.\n` +
            `Ask the user to type exactly: ${r.expect}. Only after they have, call ${r.tool} again with the same arguments plus confirmation_token (${sealed}) and confirmation_text (what they typed). The token works for 5 minutes, for this action only.`,
        },
      ],
      structuredContent: { needs_confirmation: true, expect: r.expect, confirmation_token: sealed, expires_in_seconds: CONFIRM_TTL_SECONDS },
    },
  };
}
