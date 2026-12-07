/**
 * Loads a company's policies and product descriptions, with their embeddings.
 * Shared by npm run embed (against Neon), npm run eval:retrieval and the tests
 * (against PGlite). Runs with Node, never inside the Worker.
 *
 * Like copyDemoData (db.ts), it runs as the database owner, so row-level
 * security still applies (forced): the transaction sets the company first, and
 * every row it writes belongs to that company. Running it again replaces the
 * documents and refreshes the descriptions, so it is safe to repeat.
 */
import { POLICY_SETS, PRODUCT_DESCRIPTIONS } from "../data/knowledge.ts";
import { ORG_ID, type SqlClient } from "./db.ts";
import { type Embedder, splitRules, toVectorText } from "../src/embedding.ts";
import { replaceDocument } from "../src/policy.ts";

export type PolicyKind = keyof typeof POLICY_SETS;

export async function loadKnowledge(
  db: SqlClient,
  orgId: string,
  kind: PolicyKind,
  embedder: Embedder,
): Promise<{ documents: number; passages: number; products: number }> {
  if (!ORG_ID.test(orgId) || orgId === "demo") throw new Error(`Not a company ID: ${orgId}`);
  const set = POLICY_SETS[kind];

  // Embed first, outside the transaction: the model may take a while.
  const docs = Object.entries(set).map(([name, text]) => ({ name, rules: splitRules(text) }));
  const ruleTexts = docs.flatMap((d) => d.rules.map((r) => r.content));
  const productNames = Object.keys(PRODUCT_DESCRIPTIONS);
  const vectors = await embedder([...ruleTexts, ...productNames.map((n) => PRODUCT_DESCRIPTIONS[n]!)]);

  let next = 0;
  let passages = 0;
  let products = 0;
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const tx = { query: <T,>(text: string, params?: unknown[]) => db.query(text, params) as Promise<T[]> };
    for (const d of docs) {
      const withVectors = d.rules.map((r) => ({ ...r, vector: vectors[next++]! }));
      await replaceDocument(tx as never, orgId, d.name, withVectors, "npm run embed");
      passages += withVectors.length;
    }
    for (const name of productNames) {
      const rows = await db.query<{ n: number }>(
        `WITH changed AS (
           UPDATE products SET description = $1, description_embedding = $2::vector
            WHERE org_id = $3 AND name = $4 RETURNING 1
         ) SELECT count(*)::int AS n FROM changed`,
        [PRODUCT_DESCRIPTIONS[name], toVectorText(vectors[next]!), orgId, name],
      );
      next++;
      products += rows[0]?.n ?? 0;
    }
    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => {});
    throw error;
  }
  return { documents: docs.length, passages, products };
}
