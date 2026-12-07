import { env } from "cloudflare:workers";
import { type AiLike, type Embedder, testEmbedder, workersAiEmbedder } from "./embedding";

/**
 * The embedder this Worker uses. In production it is bge-m3 on Workers AI
 * (the AI binding). The tests set EMBEDDER=test in vitest.config.ts, which
 * switches to the deterministic test embedder, so tests and CI need no network
 * and no Workers AI usage. wrangler.jsonc never sets EMBEDDER.
 */
export function getEmbedder(): Embedder {
  const e = env as unknown as { EMBEDDER?: string };
  return e.EMBEDDER === "test" ? testEmbedder : workersAiEmbedder(env.AI as unknown as AiLike);
}

/** The similarity thresholds (wrangler.jsonc vars): below them a search abstains. */
export function thresholds(): { policy: number; product: number } {
  const e = env as unknown as { SEARCH_THRESHOLD?: string; PRODUCT_THRESHOLD?: string };
  const read = (v: string | undefined, fallback: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : fallback);
  return { policy: read(e.SEARCH_THRESHOLD, 0.55), product: read(e.PRODUCT_THRESHOLD, 0.5) };
}
