/**
 * Shows how Postgres runs a search by meaning, and which indexes exist.
 * Run: npm run db:explain -- --org <companyId>  (uses your owner DATABASE_URL, like db:migrate, on the shared database).
 * Read-only: EXPLAIN ANALYZE of a SELECT, inside a transaction that is rolled back.
 */
import { testEmbedVector, toVectorText } from "../src/embedding.ts";
import { connectNeon } from "./neon-client.ts";
import { tenantDatabases, urlFor } from "./tenant-dbs.ts";

const { db, close } = await connectNeon(urlFor(tenantDatabases()[0]!.database));
try {
  // The owner sees a company's rows only after setting the company (forced RLS), so the company is required.
  const org = process.argv.includes("--org") ? process.argv[process.argv.indexOf("--org") + 1]! : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(org)) {
    console.error("Usage: npm run db:explain -- --org <companyId>   (db:seed prints your company id)");
    process.exit(1);
  }

  await db.exec("BEGIN");
  await db.exec("SET LOCAL ROLE mcp_connector");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
  const vector = toVectorText(testEmbedVector("discount"));
  const plan = await db.query<Record<string, string>>(
    `EXPLAIN (ANALYZE, COSTS OFF) SELECT d.name, p.line, 1 - (p.embedding <=> $1::vector) AS similarity
       FROM policy_passages p JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $2 ORDER BY p.embedding <=> $1::vector LIMIT 3`,
    [vector, org],
  );
  console.log("\nQuery plan for the policy search:");
  for (const line of plan) console.log("  " + Object.values(line)[0]);
  await db.exec("ROLLBACK");

  const idx = await db.query<{ indexname: string; indexdef: string }>(
    "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%hnsw%'",
  );
  console.log("\nVector indexes:");
  for (const i of idx) console.log(`  ${i.indexname}: ${i.indexdef}`);
  console.log("\nIf the plan says Seq Scan, Postgres compared the question with every passage of the company (exact). 'Index Scan using ..._hnsw' means it used the vector index (approximate). At a few dozen passages the scan is the right choice.");
} finally {
  await close();
}
