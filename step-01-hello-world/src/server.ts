import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Builds a brand-new MCP server with its tools registered.
 *
 * Why a factory and not one shared server: the Worker answers many requests at
 * the same time. If every request shared one McpServer, the state of one call
 * could leak into another. The handler in index.ts calls this function once per
 * request, so each request gets its own server and nothing is kept in memory
 * between requests.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Say hello to a person by name. Use this when the user asks you to greet, welcome or say hi to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "name must not be empty")
          .max(100, "name must be 100 characters or fewer")
          .describe("The name of the person to greet, for example 'Naila'."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time. Pass an IANA time zone such as 'Asia/Karachi' or 'Europe/London' to get the local time there; leave it out to get UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "Optional IANA time zone name, for example 'Asia/Karachi'. Defaults to 'UTC'.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        iso: z.string(),
        local: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();
      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // An unknown zone is the caller's mistake, so return a clear,
        // recoverable error the model can fix instead of throwing.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${zone}". Use an IANA name such as "Asia/Karachi", "Europe/London" or "UTC".`,
            },
          ],
        };
      }
      const result = { timezone: zone, iso: now.toISOString(), local };
      return {
        content: [{ type: "text", text: `It is ${local} (${zone}).` }],
        structuredContent: result,
      };
    },
  );

  return server;
}
