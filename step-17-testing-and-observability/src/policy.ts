/**
 * The fixed SQL for search by meaning (book lessons 19.13 to 19.15).
 *
 * Like sales.ts and orders.ts, every function runs inside db.forTenant: the
 * company is set for the transaction, so row-level security filters every
 * table to it, and each query also filters on org_id (a second lock). The
 * question's vector goes in as a $n parameter, never into the SQL text.
 *
 * Only type imports here, so the Worker, the scripts and the tests share it.
 */
import type { Tx } from "./db";
import { toVectorText } from "./embedding.ts";

export type Passage = { document: string; line: number; text: string; similarity: number };
export type ProductHit = { name: string; category: string; price: number; description: string; similarity: number };

/** What a search tool needs back: the hits above the threshold, or an honest "nothing close enough". */
export type Search<T> = { results: T[]; abstained: boolean; threshold: number; closest: number | null };

function decide<T extends { similarity: number }>(rows: T[], threshold: number): Search<T> {
  const results = rows.filter((r) => r.similarity >= threshold);
  return { results, abstained: results.length === 0, threshold, closest: rows[0]?.similarity ?? null };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The nearest passages of this company's documents. `<=>` is cosine distance
 * (0 = same direction), so 1 - distance is the similarity (1 = same meaning).
 * ORDER BY the distance expression itself, so an index on it can be used.
 */
export async function searchPolicy(tx: Tx, orgId: string, vector: number[], limit: number, threshold: number): Promise<Search<Passage>> {
  const rows = await tx.query<{ document: string; line: number; text: string; similarity: number }>(
    `SELECT d.name AS document, p.line, p.content AS text,
            1 - (p.embedding <=> $1::vector) AS similarity
       FROM policy_passages p
       JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $2
      ORDER BY p.embedding <=> $1::vector
      LIMIT $3`,
    [toVectorText(vector), orgId, limit],
  );
  return decide(rows.map((r) => ({ ...r, line: Number(r.line), similarity: round(Number(r.similarity)) })), threshold);
}

/** The nearest products of this company, by the meaning of their descriptions. */
export async function searchProducts(tx: Tx, orgId: string, vector: number[], limit: number, threshold: number): Promise<Search<ProductHit>> {
  const rows = await tx.query<{ name: string; category: string; price: string; description: string; similarity: number }>(
    `SELECT p.name, c.name AS category, p.list_price AS price, p.description,
            1 - (p.description_embedding <=> $1::vector) AS similarity
       FROM products p
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $2 AND p.description_embedding IS NOT NULL
      ORDER BY p.description_embedding <=> $1::vector
      LIMIT $3`,
    [toVectorText(vector), orgId, limit],
  );
  return decide(rows.map((r) => ({ ...r, price: Number(r.price), similarity: round(Number(r.similarity)) })), threshold);
}

/** True when this company already has a document with that name (so adding it would REPLACE it). */
export async function documentExists(tx: Tx, orgId: string, name: string): Promise<boolean> {
  const rows = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM policy_documents WHERE org_id = $1 AND name = $2", [orgId, name]);
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Replaces one document of this company with a new version, all or nothing:
 * the document row is created or touched, its old passages are deleted and the
 * new ones inserted, in the caller's one transaction. The embeddings were made
 * before the transaction opened, so it never waits on the network.
 */
export async function replaceDocument(
  tx: Tx,
  orgId: string,
  name: string,
  passages: { line: number; content: string; vector: number[] }[],
  updatedBy: string,
): Promise<{ replaced: number; added: number }> {
  const [doc] = await tx.query<{ document_id: number }>(
    `INSERT INTO policy_documents (org_id, name, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, name) DO UPDATE SET updated_at = now(), updated_by = EXCLUDED.updated_by
     RETURNING document_id`,
    [orgId, name, updatedBy],
  );
  const documentId = doc!.document_id;
  const removed = await tx.query<{ n: number }>(
    "WITH gone AS (DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2 RETURNING 1) SELECT count(*)::int AS n FROM gone",
    [orgId, documentId],
  );
  for (const p of passages) {
    await tx.query(
      "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)",
      [orgId, documentId, p.line, p.content, toVectorText(p.vector)],
    );
  }
  return { replaced: removed[0]?.n ?? 0, added: passages.length };
}
