import { env } from "cloudflare:workers";
import type { Identity } from "./identity";

/**
 * The tenant context: who is calling, for which company, with what role, and
 * on which tier. Resolved ONCE per request (index.ts) from the verified token
 * plus a fresh membership lookup, and handed to every tool. Nothing in it ever
 * comes from tool input.
 */
export type Tier = "shared" | "enterprise";
export const DB_BINDINGS = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"] as const;
export type DbBinding = (typeof DB_BINDINGS)[number];

export type TenantContext = Identity & {
  tier: Tier;
  /** Which Hyperdrive binding (database) this company's data lives in. */
  dbBinding: DbBinding;
  /** One ID per MCP request, carried into logs and background work. */
  requestId: string;
};

/**
 * Carried with every queue message, Workflow run, task and event from step 12
 * on. The handler re-checks the user's membership and role before acting, so
 * work started by someone who was removed since does nothing (AGENTS.md,
 * "Authority at run time").
 */
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export function envelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

// Better Auth IDs are letters, digits, - and _. Key parts are simple words.
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PART = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * A KV key (or cache key, or log field) that starts with the company:
 * tenantKey(ctx, "settings") is "org:<orgId>:settings". A part with a ":" is
 * refused, so no value can climb out of the company's prefix.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!ID.test(ctx.orgId)) throw new Error("tenantKey: not a company ID");
  if (parts.length === 0) throw new Error("tenantKey: give at least one part");
  for (const p of parts) if (!PART.test(p)) throw new Error(`tenantKey: bad part "${p}"`);
  return ["org", ctx.orgId, ...parts].join(":");
}

/**
 * A Durable Object name for this company and user (step 11):
 * org:<orgId>:user:<userId>, or org:<orgId> for company-wide state.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  if (!ID.test(ctx.orgId) || !ID.test(ctx.userId)) throw new Error("tenantObjectName: bad IDs");
  return scope === "company" ? `org:${ctx.orgId}` : `org:${ctx.orgId}:user:${ctx.userId}`;
}

/** The tier lookup, for the router. Read from the shared database, under RLS. */
export type TierLookup = (orgId: string) => Promise<{ tier: Tier; dbBinding: DbBinding }>;

/**
 * Adds the tier to a verified identity. The tier changes rarely (an operator
 * runs npm run tenant:set-tier), so it is cached in KV for 60 seconds under
 * org:<orgId>:tenant; the script clears that key when it changes a tier.
 */
export async function resolveTenant(identity: Identity, requestId: string, lookup: TierLookup): Promise<TenantContext> {
  const key = tenantKey(identity, "tenant");
  const cached = await env.CACHE.get<{ tier: Tier; dbBinding: DbBinding }>(key, "json");
  let where = cached;
  if (!where || !DB_BINDINGS.includes(where.dbBinding)) {
    where = await lookup(identity.orgId);
    await env.CACHE.put(key, JSON.stringify(where), { expirationTtl: 60 });
  }
  return { ...identity, ...where, requestId };
}
