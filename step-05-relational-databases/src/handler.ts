import { createMcpHandler } from "agents/mcp/server";
import type { McpRequestContext } from "@modelcontextprotocol/server";
import type { Identity } from "./identity";
import { createServer } from "./server";

/**
 * Builds the /mcp handler. index.ts calls this once, at module level, and
 * calls `handler.fetch(request, { authInfo })` only after the token has been
 * verified and the caller's membership looked up (see index.ts).
 *
 * The verified Identity travels in authInfo.extra.identity to the per-request
 * server factory below. If it is missing, the factory refuses to build a
 * server at all, so no tool can ever run without a known user and company.
 */
export function identityFrom(ctx: McpRequestContext): Identity {
  const identity = (ctx.authInfo?.extra as { identity?: Identity } | undefined)?.identity;
  if (!identity) throw new Error("No verified identity for this MCP request");
  return identity;
}

export function buildMcpHandler() {
  return createMcpHandler((ctx) => createServer(identityFrom(ctx)), { route: "/mcp" });
}
