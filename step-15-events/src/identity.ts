import type { JWTPayload } from "jose";
import { ORG_CLAIM } from "./auth-options";

/** Who is calling, as every tool sees it. Built once per request, here only. */
export type Identity = {
  userId: string;
  orgId: string;
  role: "admin" | "member";
  /** The OAuth client the token was issued to (for example Claude or ChatGPT). */
  clientId: string;
  scopes: string[];
};

export type IdentityResult =
  | { ok: true; identity: Identity }
  | { ok: false; status: 401 | 403; error: string; description: string };

/**
 * The user's role in the company, read from D1 right now: "admin", "member",
 * or null when they are not a member (removed, or never were). Used on every
 * request (resolveIdentity) and again by background work before each write
 * (src/imports.ts), so a removal or demotion takes effect on the next action.
 * Better Auth may store several roles as "a,b"; "owner" counts as admin too.
 */
export async function lookupRole(db: D1Database, userId: string, orgId: string): Promise<"admin" | "member" | null> {
  const row = await db
    .prepare('SELECT "role" FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2 LIMIT 1')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  const roles = row.role.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

/**
 * Turns a verified access token into an Identity.
 *
 * requireMcpAuth has already checked the token's signature, issuer, audience
 * (our /mcp URL) and expiry before this runs. Here we:
 *   - take the user from `sub` and the company from our `org_id` claim, which
 *     was written when the user picked a company at sign-in;
 *   - look the membership up in D1 on every request, so a user who was removed
 *     from the company, or demoted, loses access on their very next call.
 */
export async function resolveIdentity(db: D1Database, claims: JWTPayload): Promise<IdentityResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : "";
  if (!userId || !orgId) {
    return {
      ok: false,
      status: 401,
      error: "invalid_token",
      description: "This token has no user or company. Disconnect and connect again to choose a company.",
    };
  }

  const role = await lookupRole(db, userId, orgId);
  if (!role) {
    return {
      ok: false,
      status: 403,
      error: "insufficient_scope",
      description: "You are no longer a member of the company this connection was made for.",
    };
  }

  const scope = typeof claims.scope === "string" ? claims.scope : "";
  return {
    ok: true,
    identity: {
      userId,
      orgId,
      role,
      clientId: typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : "unknown",
      scopes: scope.split(" ").filter(Boolean),
    },
  };
}
