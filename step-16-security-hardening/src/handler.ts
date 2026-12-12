import { createMcpHandler } from "agents/mcp/server";
import type { McpRequestContext } from "@modelcontextprotocol/server";
import { createServer } from "./server";
import type { TenantContext } from "./tenant";

/**
 * Builds the /mcp handler. index.ts calls this once, at module level, and
 * calls `handler.fetch(request, { authInfo })` only after the token has been
 * verified, the membership looked up and the company's tier resolved.
 *
 * The tenant context travels in authInfo.extra.tenant to the per-request
 * server factory below. If it is missing, the factory refuses to build a
 * server at all, so no tool can ever run without a known user and company.
 */
export function tenantFrom(ctx: McpRequestContext): TenantContext {
  const tenant = (ctx.authInfo?.extra as { tenant?: TenantContext } | undefined)?.tenant;
  if (!tenant) throw new Error("No tenant context for this MCP request");
  return tenant;
}

export function buildMcpHandler() {
  return createMcpHandler((ctx) => createServer(tenantFrom(ctx)), { route: "/mcp" });
}
