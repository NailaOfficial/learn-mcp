import { env } from "cloudflare:workers";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { createAuth, type Auth } from "./auth-options";

/**
 * CIMD transport for Cloudflare Workers.
 *
 * With CIMD, a client's ID is an HTTPS URL, and we fetch it to read the
 * client's name and redirect URIs. Fetching a URL that a stranger chose is a
 * classic SSRF risk (making the server call somewhere it should not). Better
 * Auth's own transport needs Node's DNS and https modules, so on Workers we
 * use fetch with these limits:
 *   - only https, no IP-address hosts, no localhost-style names;
 *   - redirects are returned, never followed (CIMD requires that);
 *   - Workers' outbound fetch cannot reach private network addresses at all.
 */
export const workersClientMetadataFetch: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const host = url.hostname.toLowerCase();
  const isIpLiteral = /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[");
  if (
    url.protocol !== "https:" ||
    isIpLiteral ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    !host.includes(".")
  ) {
    throw new TypeError(`Refusing to fetch client metadata from ${url.origin}`);
  }
  return fetch(url, { ...init, redirect: "manual" });
};

let cached: Auth | undefined;

/**
 * One Better Auth instance per copy of the Worker. It keeps no user data in
 * memory: users, sessions, companies and tokens all live in D1.
 */
export function getAuth(): Auth {
  if (!cached) {
    if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
      throw new Error("BETTER_AUTH_SECRET is missing or too short (set it with wrangler secret put).");
    }
    cached = createAuth({
      baseURL: env.BASE_URL,
      secret: env.BETTER_AUTH_SECRET,
      database: env.AUTH_DB,
      fetchClientMetadataResource: workersClientMetadataFetch,
    });
  }
  return cached;
}
