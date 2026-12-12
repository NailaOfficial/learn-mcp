import { tracing } from "cloudflare:workers";

/**
 * Step 17: a custom span (Cloudflare Workers tracing). It nests under the automatic spans of the request,
 * so the trace of one tool call reads: tool, then the database transaction, then the queue send or the
 * Workflow start. Attributes are plain ids and names, never tool arguments, tokens or customer text.
 * If tracing is off or unavailable (some test setups), it just runs the function.
 */
export async function span<T>(name: string, attributes: Record<string, string | number | boolean>, fn: () => Promise<T>): Promise<T> {
  if (!tracing || typeof tracing.enterSpan !== "function") return fn();
  return tracing.enterSpan(name, async (s) => {
    try {
      s.setAttributes(attributes);
    } catch {
      /* attributes are best effort */
    }
    try {
      return await fn();
    } catch (error) {
      try {
        s.recordException(error as Error);
      } catch {
        /* ignore */
      }
      throw error;
    }
  });
}
