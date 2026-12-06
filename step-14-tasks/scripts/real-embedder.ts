/** The real embedder for npm scripts: the AI binding of scripts/wrangler.ai.jsonc, through wrangler. */
import { join } from "node:path";
import { type Embedder, workersAiEmbedder } from "../src/embedding.ts";

export async function realEmbedder(): Promise<{ embedder: Embedder; close: () => Promise<void> }> {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ AI: { run(model: string, input: { text: string[] }): Promise<unknown> } }>({
    configPath: join(import.meta.dirname, "wrangler.ai.jsonc"),
  });
  return { embedder: workersAiEmbedder(proxy.env.AI), close: () => proxy.dispose() };
}
