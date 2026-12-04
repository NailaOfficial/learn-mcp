/**
 * Turning text into embeddings (book lessons 19.13, 19.14 and field guide F4).
 *
 * This file imports nothing from the Worker runtime, so the Worker, the npm
 * scripts (run with Node) and the tests all share it.
 *
 * Two embedders have the same shape, text in and 1,024 numbers out:
 *   - the real one: bge-m3 on Workers AI (the AI binding);
 *   - a deterministic test one, for unit tests and CI, that needs no network.
 *
 * A question and the passages it is matched with MUST be embedded by the same
 * model. Vectors from two different models live in two unrelated spaces, so
 * comparing them gives meaningless distances.
 */

/** bge-m3 gives 1,024 numbers per text. The database columns are vector(1024). */
export const DIMENSIONS = 1024;
export const MODEL = "@cf/baai/bge-m3";

/** The part of the Workers AI binding we use (so tests and scripts can pass a stand-in). */
export interface AiLike {
  run(model: string, input: { text: string[] }): Promise<unknown>;
}

export type Embedder = (texts: string[]) => Promise<number[][]>;

/** Fails loudly unless every vector has exactly 1,024 finite numbers. */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embedding model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== DIMENSIONS || v.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      throw new Error(`Expected every embedding to have ${DIMENSIONS} numbers, got ${Array.isArray(v) ? v.length : typeof v}.`);
    }
  }
  return vectors as number[][];
}

/** The real embedder: bge-m3 through the Workers AI binding, in small batches. */
export function workersAiEmbedder(ai: AiLike): Embedder {
  return async (texts) => {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 20) {
      const batch = texts.slice(i, i + 20);
      const result = (await ai.run(MODEL, { text: batch })) as { data?: unknown };
      out.push(...checkVectors(result?.data, batch.length));
    }
    return out;
  };
}

// ------------------------------------------------------------ the test embedder

const STOP = new Set(
  ("a an and are as at be by can do does for from get give has have how i if in is it its my of on or our so that the their them then this to " +
    "up we what when where which who will with you your us any much many should would could may").split(" "),
);

/**
 * A few word families, so the test embedder treats "refund" and "money back" alike,
 * the way a real model would. This is the only "meaning" the test embedder has;
 * it exists so CI is deterministic, not to replace bge-m3 (the measured run
 * in NOTES.md uses the real model).
 */
const FAMILIES: Record<string, string> = {
  refund: "refund", reimburse: "refund", repay: "refund", repaid: "refund", return: "refund", returns: "refund", send: "refund", back: "refund", exchange: "refund",
  discount: "discount", rebate: "discount", reduction: "discount", cheaper: "discount", off: "discount", percent: "discount",
  credit: "credit", pay: "credit", paid: "credit", payment: "credit", unpaid: "credit", invoice: "credit", overdue: "credit", owe: "credit", late: "credit",
  freight: "freight", shipping: "freight", delivery: "freight", postage: "freight",
  opened: "opened", used: "opened", unsealed: "opened",
  new: "new", first: "new", newcomer: "new",
  customer: "customer", client: "customer", buyer: "customer",
  approval: "approve", approve: "approve", permission: "approve", authorise: "approve", authorize: "approve", manager: "approve", asking: "approve",
  limit: "limit", ceiling: "limit", maximum: "limit", cap: "limit",
  days: "days", day: "days", weeks: "days",
  stop: "hold", hold: "hold", block: "hold", withhold: "hold", shipping_stop: "hold",
  clean: "clean", cleaning: "clean", cleaner: "clean", sanitizer: "clean", wipe: "clean", dust: "clean", disinfect: "clean", tidy: "clean", floor: "clean",
  tv: "display", screen: "display", monitor: "display", projector: "display", hdmi: "display",
  staple: "staple", stapler: "staple", fasten: "staple", attach: "staple", pages: "staple", binding: "staple",
  mouse: "mouse", cursor: "mouse", pointer: "mouse", wireless: "mouse",
};

function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = w.slice(0, -3) + "y";
  else if (w.length > 4 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 3 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  return w;
}

export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOP.has(w))
    .map((w) => FAMILIES[w] ?? FAMILIES[stem(w)] ?? stem(w));
}

/** FNV-1a, a tiny stable hash, so a word always lands in the same slot. */
function hash(word: string, seed: number): number {
  let h = 0x811c9dc5 ^ seed;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** A word-hashing embedder: same text, same vector, every time, with no network. */
export function testEmbedVector(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const t of tokens(text)) {
    // Two slots per word, with a sign, so unrelated words rarely collide.
    for (const seed of [1, 2]) {
      const h = hash(t, seed);
      v[h % DIMENSIONS]! += h & 0x80000000 ? -1 : 1;
    }
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm === 0 ? v : v.map((x) => x / norm);
}

export const testEmbedder: Embedder = async (texts) => texts.map(testEmbedVector);

// ------------------------------------------------------------ helpers

/** pgvector's text form of a vector: [0.1,0.2,...]. Sent as a $n parameter, cast with ::vector. */
export function toVectorText(v: number[]): string {
  return `[${v.join(",")}]`;
}

/**
 * Splits a policy document into one passage per rule. A rule is a numbered line
 * ("1. ..." or "1) ..."), or, when the document has no numbers, one paragraph.
 * `line` is the rule's position in the document (1, 2, 3...), which is what a
 * citation points at.
 */
export function splitRules(text: string): { line: number; content: string }[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim());
  const numbered = lines.filter((l) => /^\d{1,3}[.)]\s+\S/.test(l));
  const rules = numbered.length > 0 ? numbered.map((l) => l.replace(/^\d{1,3}[.)]\s+/, "")) : text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, " ").trim());
  return rules.filter((r) => r.length > 0).map((content, i) => ({ line: i + 1, content }));
}
