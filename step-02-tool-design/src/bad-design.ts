/**
 * A DELIBERATELY BAD version of the notes tools, kept only for comparison
 * (see DESIGN-COMPARISON.md). It is never registered on the live server:
 * src/server.ts does not import this file.
 *
 * What is wrong with it, on purpose:
 * - a vague name ("notes") that says nothing about what it does
 * - one tool that both reads and deletes, chosen by a free-text "action"
 * - no description, so the model has to guess when to call it
 * - loose input: any string for action and id, an untyped "data" blob
 * - no annotations, so the host cannot tell a read from a delete
 * - no structured output, and errors thrown instead of returned
 */
import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    "notes",
    {
      inputSchema: z.object({
        action: z.string(),
        id: z.string().optional(),
        data: z.any(), // `any` on purpose: this is the example of what not to do
      }),
    },
    async ({ action, id, data }) => {
      if (action === "get") {
        const v = await env.NOTES.get("note:" + id);
        if (!v) throw new Error("not found"); // opaque, and crashes the call
        return { content: [{ type: "text", text: v }] };
      }
      if (action === "del" || action === "delete" || action === "remove") {
        await env.NOTES.delete("note:" + id); // "succeeds" even if nothing was there
        return { content: [{ type: "text", text: "ok" }] };
      }
      if (action === "add") {
        await env.NOTES.put("note:" + Date.now(), JSON.stringify(data));
        return { content: [{ type: "text", text: "ok" }] }; // no ID to refer back to
      }
      throw new Error("bad action");
    },
  );
}
