import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

/**
 * Builds the /mcp handler. index.ts calls this once, at module level.
 *
 * The handler owns the `subscriptions/listen` streams, and its `notify`
 * controls publish "the list changed" events to them. So each per-request
 * server gets a small callback that calls notify after a note is created or
 * deleted. (`handler` is only read inside the callback, at request time, by
 * which point it has been assigned.)
 *
 * Limit: the default event bus lives in this copy (isolate) of the Worker.
 * Cloudflare may run many copies, so a note created on one copy only reaches
 * listen streams that are open on that same copy. That is fine for this step
 * (no client relies on it yet, and tools/list and resources/list are cheap
 * to re-read); a shared bus, for example a Durable Object, fixes it (step 11).
 */
export function buildMcpHandler() {
  const handler = createMcpHandler(
    () =>
      createServer({
        notesListChanged: () => handler.notify.resourcesChanged(),
        noteUpdated: (uri) => handler.notify.resourceUpdated(uri),
      }),
    { route: "/mcp" },
  );
  return handler;
}
