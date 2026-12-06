/**
 * The retrieval question set (book lesson 19.16): fixed questions with the
 * passage that must come back, or "abstain". Runs in memory (PGlite) with the
 * real migrations, the real search SQL and a chosen embedder, so a change that
 * makes retrieval worse shows up as a number going down before a user sees a
 * wrong citation.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { searchPolicy } from "../src/policy.ts";
import type { Embedder } from "../src/embedding.ts";
import { freshDatabase } from "../test/pg-service.ts";
import { loadKnowledge, type PolicyKind } from "./knowledge.ts";

export type Question = { company: PolicyKind; question: string; expect: { document: string; line: number } | "abstain" };
export type Row = { company: string; question: string; expected: string; top: string; similarity: number | null; ok: boolean };
export type EvalResult = { rows: Row[]; found: number; answerable: number; abstained: number; shouldAbstain: number };

const root = join(import.meta.dirname, "..");
export const questions = (): Question[] => JSON.parse(readFileSync(join(root, "evals", "retrieval.json"), "utf8")).questions;
export const baseline = (): { found: number; abstained: number } => JSON.parse(readFileSync(join(root, "evals", "baseline.json"), "utf8"));

export async function runEval(embedder: Embedder, threshold: number, limit = 3): Promise<EvalResult> {
  const { pg, db } = await freshDatabase();
  try {
    // Two companies, one in the database, each with its own policy set.
    await loadKnowledge(db, "eval-standard", "standard", embedder);
    await loadKnowledge(db, "eval-strict", "strict", embedder);
    const orgOf = (c: PolicyKind) => `eval-${c}`;
    const rows: Row[] = [];
    for (const q of questions()) {
      const [vector] = await embedder([q.question]);
      const orgId = orgOf(q.company);
      // The search runs as the connector, with the company set, like the Worker does.
      await db.exec("BEGIN READ ONLY");
      await db.exec("SET LOCAL ROLE mcp_connector");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const found = await searchPolicy({ query: (t: string, p?: unknown[]) => db.query(t, p) } as never, orgId, vector!, limit, threshold);
      await db.exec("ROLLBACK");
      const top = found.results[0];
      const expected = q.expect === "abstain" ? "abstain" : `${q.expect.document}, line ${q.expect.line}`;
      const ok =
        q.expect === "abstain"
          ? found.abstained
          : found.results.some((r) => r.document === (q.expect as { document: string }).document && r.line === (q.expect as { line: number }).line);
      rows.push({
        company: q.company,
        question: q.question,
        expected,
        top: top ? `${top.document}, line ${top.line}` : "(abstained)",
        similarity: found.closest,
        ok,
      });
    }
    const answerable = rows.filter((r) => r.expected !== "abstain");
    const shouldAbstain = rows.filter((r) => r.expected === "abstain");
    return {
      rows,
      found: answerable.filter((r) => r.ok).length,
      answerable: answerable.length,
      abstained: shouldAbstain.filter((r) => r.ok).length,
      shouldAbstain: shouldAbstain.length,
    };
  } finally {
    await pg.close();
  }
}
