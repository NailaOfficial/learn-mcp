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
 *
 * Notifications (from step 03): the handler's `notify` controls publish "the
 * list changed" events to open subscriptions/listen streams on this copy of
 * the Worker. They carry no note data. They are not filtered per user yet, so
 * a listener can learn that "some note changed somewhere"; a per-user stream
 * (for example a Durable Object per user, step 11) would fix that.
 */
export function identityFrom(ctx: McpRequestContext): Identity {
  const identity = (ctx.authInfo?.extra as { identity?: Identity } | undefined)?.identity;
  if (!identity) throw new Error("No verified identity for this MCP request");
  return identity;
}

export function buildMcpHandler() {
  const handler = createMcpHandler(
    (ctx) =>
      createServer(identityFrom(ctx), {
        notesListChanged: () => handler.notify.resourcesChanged(),
        noteUpdated: (uri) => handler.notify.resourceUpdated(uri),
      }),
    { route: "/mcp" },
  );
  return handler;
}
