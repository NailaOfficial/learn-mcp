import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. It holds no request data: for every
// request it calls createServer() to build a fresh McpServer (spec 2026-07-28
// is stateless, so there are no sessions to remember).
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    // A tiny health check, so a person (or a smoke test) can see the Worker is up.
    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "learn-mcp-step-01",
        mcp: `${url.origin}/mcp`,
        status: "ok",
      });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
