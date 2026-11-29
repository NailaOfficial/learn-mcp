/**
 * Runs in Node, inside the vitest process (not in the Worker). It gives the
 * Worker tests a real Postgres: PGlite, Postgres compiled to WebAssembly,
 * in memory, with our real migrations applied. The Worker reaches it through
 * the TEST_PG service binding (see vitest.config.ts and serviceDb in src/db.ts).
 */
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applyMigrations, copyDemoData, readMigrations, type SqlClient } from "../scripts/db.ts";

export function pgliteClient(pg: PGlite): SqlClient {
  return {
    exec: async (sql) => {
      await pg.exec(sql);
    },
    query: async <T,>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows,
  };
}

/** A fresh in-memory database with every migration applied (demo company loaded). */
export async function freshDatabase(): Promise<{ pg: PGlite; db: SqlClient }> {
  const pg = new PGlite();
  const db = pgliteClient(pg);
  await applyMigrations(db, readMigrations(join(import.meta.dirname, "..", "db", "migrations")), () => {});
  return { pg, db };
}

let ready: Promise<{ pg: PGlite; db: SqlClient }> | undefined;

/**
 * The TEST_PG service. POST /read {queries}: runs them in one READ ONLY
 * transaction, like Neon does for the Worker. POST /seed {orgId}: copies the
 * demo data into that company, like npm run db:seed.
 */
export async function pgService(request: Request): Promise<Response> {
  ready ??= freshDatabase();
  const { pg, db } = await ready;
  const url = new URL(request.url);
  try {
    if (url.pathname === "/seed") {
      const { orgId } = (await request.json()) as { orgId: string };
      return Response.json(await copyDemoData(db, orgId));
    }
    const { queries } = (await request.json()) as { queries: { text: string; params: unknown[] }[] };
    const results = await pg.transaction(async (tx) => {
      await tx.exec("SET TRANSACTION READ ONLY");
      const out: unknown[][] = [];
      for (const q of queries) out.push((await tx.query(q.text, q.params)).rows);
      return out;
    });
    return Response.json(results);
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
}
