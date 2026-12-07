import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { getAuth } from "./auth";
import { buildMcpHandler } from "./handler";
import { lookupTier } from "./db";
import { resolveIdentity } from "./identity";
import { handleQueue } from "./imports";
import { handleTasksHttp } from "./tasks-http";
import { handleEventsHttp } from "./events-http";
import { handleEventsQueue } from "./event-queue";
import { billingCancelPage, billingSuccessPage, handleStripeWebhook } from "./billing-http";
import { resolveTenant, type TenantContext } from "./tenant";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage } from "./pages";

// Created once, when the Worker starts. It holds no request data: for every
// request it builds a fresh McpServer (spec 2026-07-28 is stateless, so there
// are no sessions to remember). See handler.ts for the change notifications.
const mcpHandler = buildMcpHandler();

// Cloudflare finds a Durable Object class by its export from the Worker's entry file.
export { UserState } from "./user-state";
// Step 20: the per-company usage counter (wrangler.jsonc durable_objects).
export { CompanyUsage } from "./usage";
// The Workflow class Cloudflare runs for SALES_REPORT (wrangler.jsonc "workflows").
export { SalesReportWorkflow } from "./report-workflow";
// Step 15: the company-wide object that keeps webhook subscriptions (wrangler.jsonc durable_objects).
export { CompanyEvents } from "./company-events";

/** A JSON-RPC style auth error with the RFC 6750 challenge header. */
function authError(status: 401 | 403, error: string, description: string): Response {
  const resourceMetadata = `${env.BASE_URL}/.well-known/oauth-protected-resource/mcp`;
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: description } },
    {
      status,
      headers: {
        "www-authenticate": `Bearer error="${error}", error_description="${description}", resource_metadata="${resourceMetadata}"`,
      },
    },
  );
}

let protectedMcp: ((request: Request) => Promise<Response>) | undefined;

/**
 * /mcp behind sign-in. requireMcpAuth (Better Auth's MCP plugin):
 *   - answers a request with no or a bad token with 401 + WWW-Authenticate,
 *     pointing to our protected-resource metadata, so Claude and ChatGPT know
 *     where to send the user to sign in;
 *   - checks the token's signature (our JWKS), issuer, audience (this /mcp URL
 *     only) and expiry; requires our "sales" scope.
 * Then we look the caller's membership up in D1 (identity.ts), add the
 * company's tier and database (tenant.ts), and hand the resulting tenant
 * context to the MCP handler, once per request. Tools never see the raw token.
 */
function mcpBehindAuth(): (request: Request) => Promise<Response> {
  if (!protectedMcp) {
    protectedMcp = requireMcpAuth(
      getAuth(),
      async (request, claims) => {
        const result = await resolveIdentity(env.AUTH_DB, claims);
        if (!result.ok) return authError(result.status, result.error, result.description);
        const { identity } = result;
        let tenant: TenantContext;
        try {
          tenant = await resolveTenant(identity, crypto.randomUUID(), lookupTier);
        } catch {
          console.error("tenant lookup failed", { orgId: identity.orgId });
          return Response.json(
            { error: "temporarily_unavailable", error_description: "Your company's data can't be reached right now. Try again in a moment." },
            { status: 503 },
          );
        }
        // Tasks (step 14): the SDK has no Tasks runtime, so tasks/get, tasks/update, tasks/cancel and the
        // task-creating tools/call are answered here, with the same verified tenant. Everything else goes on.
        const tasked = await handleTasksHttp(request, tenant);
        if (tasked) return tasked;
        // Events (step 15): events/list, poll, subscribe and unsubscribe, answered here for the same verified tenant.
        const evented = await handleEventsHttp(request, tenant);
        if (evented) return evented;
        return mcpHandler.fetch(request, {
          authInfo: {
            token: "[verified]", // the raw token is not passed on to tools
            clientId: identity.clientId,
            scopes: identity.scopes,
            ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
            resource: new URL(`${env.BASE_URL}/mcp`),
            extra: { tenant },
          },
        });
      },
      { resource: `${env.BASE_URL}/mcp`, requiredScopes: ["sales"] },
    );
  }
  return protectedMcp;
}

export default {
  // Queue consumer (step 12): the same Worker that serves /mcp also takes the
  // bulk-import groups off the queue, and the dead-letter queue (src/imports.ts).
  // Step 15: the events queue (and its dead-letter queue) has its own consumer, told apart by queue name.
  async queue(batch): Promise<void> {
    if (batch.queue.includes("-events")) await handleEventsQueue(batch);
    else await handleQueue(batch);
  },

  async fetch(request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/mcp") {
      return mcpBehindAuth()(request);
    }

    // Better Auth: sign-up/sign-in, organizations, and the OAuth endpoints
    // (/api/auth/oauth2/authorize, /token, /register, /consent, /continue, /jwks...).
    if (path === "/api/auth" || path.startsWith("/api/auth/")) {
      return getAuth().handler(request);
    }

    // Discovery documents MCP clients read after the first 401.
    // Protected resource metadata (RFC 9728): served by the mcp() plugin.
    if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
      return getAuth().handler(request);
    }
    // Authorization server metadata (RFC 8414). The issuer is BASE_URL/api/auth,
    // so the spec's well-known URL is /.well-known/oauth-authorization-server/api/auth.
    if (path === "/.well-known/oauth-authorization-server/api/auth" || path === "/.well-known/oauth-authorization-server") {
      return oauthProviderAuthServerMetadata(getAuth())(request);
    }
    if (path === "/.well-known/openid-configuration/api/auth" || path === "/api/auth/.well-known/openid-configuration") {
      return oauthProviderOpenIdConfigMetadata(getAuth())(request);
    }

    // Step 20: Stripe's webhook (public, protected by Stripe's signature) and the pages Stripe sends the person back to.
    if (request.method === "POST" && path === "/stripe/webhook") return handleStripeWebhook(request);
    if (request.method === "GET" && path === "/billing/success") return billingSuccessPage();
    if (request.method === "GET" && path === "/billing/cancel") return billingCancelPage();

    if (request.method === "GET") {
      if (path === "/sign-in") return signInPage();
      if (path === "/select-company") return selectCompanyPage();
      if (path === "/consent") return consentPage();
      if (path === "/accept-invitation") return acceptInvitationPage();

      // A tiny health check, so a person (or a smoke test) can see the Worker is up.
      if (path === "/") {
        return Response.json({ name: "learn-mcp-step-20", mcp: `${url.origin}/mcp`, auth: "oauth", status: "ok" });
      }
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
