import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * Better Auth settings, shared by the Worker (src/auth.ts) and by the script
 * that generates the D1 migration (scripts/generate-migration.ts). This file
 * must not import "cloudflare:workers", so the script can run in plain Node.
 *
 * One Better Auth instance plays two roles here:
 *   - the OAuth authorization server Claude and ChatGPT sign users in through
 *     (under /api/auth, plus the /sign-in, /select-company and /consent pages);
 *   - the issuer of the access tokens that /mcp checks on every request.
 */

export type AuthSettings = {
  /** Public origin of this Worker, e.g. https://learn-mcp-step-21.naila-mcp.workers.dev */
  baseURL: string;
  /** Long random secret used to sign cookies and the OAuth query (BETTER_AUTH_SECRET). */
  secret: string;
  /** D1 binding in the Worker; a node:sqlite database in the migration script. */
  database: BetterAuthOptions["database"];
  /** How CIMD fetches a client's metadata document (see auth.ts for the Workers one). */
  fetchClientMetadataResource: ClientMetadataResourceFetch;
};

/** Scopes a client may ask for. "inventory" is ours: it covers the inventory tools, including the ones that change stock and purchase orders. */
export const SCOPES = ["openid", "profile", "email", "offline_access", "inventory"] as const;

/** The claim in our access tokens that carries the company the user chose. */
export const ORG_CLAIM = "org_id";

/**
 * The two database calls our hooks need. Hooks run inside requests, after the
 * auth instance exists, so they reach Better Auth's own database adapter
 * through `getAdapter`, set at the end of createAuth.
 */
type HookAdapter = {
  create<T>(args: { model: string; data: Record<string, unknown> }): Promise<T>;
  findOne<T>(args: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
};

export function createAuth(settings: AuthSettings) {
  const resource = `${settings.baseURL}/mcp`;
  let getAdapter: (() => Promise<HookAdapter>) | undefined;
  const adapter = (): Promise<HookAdapter> => {
    if (!getAdapter) throw new Error("Better Auth is not ready yet");
    return getAdapter();
  };

  const auth = betterAuth({
    appName: "Stockroom Inventory",
    baseURL: settings.baseURL,
    basePath: "/api/auth",
    secret: settings.secret,
    database: settings.database,

    // Sign-in with email and password. Better Auth stores only a password hash.
    // No email is sent (there is no mail service), so addresses are not verified:
    // fine for this bootcamp, not for a real client (see NOTES.md).
    emailAndPassword: { enabled: true, minPasswordLength: 10, maxPasswordLength: 128 },

    // Slow down password guessing. Counters live in D1, not in memory, so
    // every copy of the Worker shares them. Cloudflare puts the caller's IP in
    // cf-connecting-ip.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // The OAuth provider issues its own tokens at /oauth2/token, so the JWT
    // plugin's session-token route is switched off (Better Auth's MCP docs).
    disabledPaths: ["/token"],

    // Every new user gets a personal company right away, with themselves as admin,
    // so there is never a signed-in user without a tenant.
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const db = await adapter();
            const now = new Date();
            const org = await db.create<{ id: string }>({
              model: "organization",
              data: { name: `${user.name || user.email.split("@")[0]}'s company`, slug: `co-${user.id.toLowerCase()}`, createdAt: now },
            });
            await db.create({
              model: "member",
              data: { organizationId: org.id, userId: user.id, role: "admin", createdAt: now },
            });
          },
        },
      },
    },

    plugins: [
      // Signs the access tokens (JWTs) and publishes the public keys at /api/auth/jwks.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants), members and roles. The creator of a company is its admin;
      // everyone else joins as a member. We use only the "admin" and "member" roles.
      // - Users can't create more companies through the API (the personal one is
      //   made by the hook above), which keeps the tenant list under control.
      // - Emails are not verified in this step, so an invitation can only be
      //   accepted from a verified address: nobody can sign up as someone else's
      //   email and take their seat in a company.
      organization({
        creatorRole: "admin",
        allowUserToCreateOrganization: false,
        // Invitations are accepted on the company page while signed in. Better
        // Auth checks the invitation is for the signed-in email, and its ID is
        // a random opaque value the invitee never has to type, so email
        // verification is not required to accept (there is no email sender yet).
        requireEmailVerificationOnInvitation: false,
      }),

      // The OAuth 2.1 server for MCP clients. It binds every token to `resource`
      // (our /mcp URL), so a token minted for another server is refused.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource,
        scopes: [...SCOPES],

        // After signing in, the user picks the company this connection is for.
        // The pick is stored on the session (activeOrganizationId) by the
        // /select-company page, and then written into the token below.
        postLogin: {
          page: "/select-company",
          // Consent is remembered per company, so connecting for a second
          // company asks again.
          consentReferenceId: ({ session }) => {
            const orgId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!orgId) throw new Error("No company selected");
            return orgId;
          },
          shouldRedirect: async ({ session, user, isContinuation }): Promise<boolean> => {
            // Always show the picker on a fresh sign-in, so the user chooses
            // on purpose. On return, accept only a company they belong to.
            if (!isContinuation) return true;
            const orgId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!orgId) return true;
            const member = await (await adapter()).findOne<{ id: string }>({
              model: "member",
              where: [
                { field: "userId", value: user.id },
                { field: "organizationId", value: orgId },
              ],
            });
            return member === null;
          },
        },

        // Put the chosen company into the access token. Tools read it from the
        // verified token, never from a tool argument. The role is NOT put in the
        // token: /mcp looks it up on every request, so a demotion takes effect
        // on the very next call instead of when the token expires.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [ORG_CLAIM]: referenceId } : {}),

        // Short-lived access tokens; clients refresh them with the refresh token.
        accessTokenExpiresIn: 60 * 60,

        // Dynamic Client Registration: deprecated in MCP 2026-07-28 but still
        // allowed as a fallback, and some clients still use it. Anyone may
        // register, so registered clients only get our scopes, never more.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: [...SCOPES],
      }),

      // Client ID Metadata Documents: the preferred way for an MCP client to
      // identify itself in 2026-07-28. Its client_id is an HTTPS URL describing it.
      cimd({
        fetchClientMetadataResource: settings.fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });

  getAdapter = async () => (await auth.$context).adapter as unknown as HookAdapter;
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
