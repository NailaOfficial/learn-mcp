import { env } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";

export type Row = Record<string, unknown>;
/** One SQL statement with $1, $2... placeholders and its values. */
export type Query = { text: string; params: unknown[] };

/** What the tools need from the database: run fixed queries, read-only. */
export interface Db {
  /**
   * Runs the queries together in one READ ONLY transaction and returns each
   * query's rows. READ ONLY is a second lock on the door: even if a query had
   * a bug, Postgres would refuse any write. (Step 06 adds a database role
   * that can't write either, and row-level security.)
   */
  read(queries: Query[]): Promise<Row[][]>;
}

/**
 * Neon's serverless driver over HTTP: each call is one HTTPS request to Neon,
 * which suits a Worker (no connection to keep open between requests). The
 * connection string is the DATABASE_URL secret, never in code or git.
 */
export function neonDb(url: string): Db {
  const sql = neon(url);
  return {
    async read(queries) {
      return (await sql.transaction(
        queries.map((q) => sql.query(q.text, q.params)),
        { readOnly: true, isolationLevel: "RepeatableRead" },
      )) as Row[][];
    },
  };
}

/**
 * The same contract answered by a service binding instead of Neon. Only the
 * tests use it: vitest.config.ts adds a TEST_PG binding backed by PGlite (real
 * Postgres in memory). wrangler.jsonc never defines TEST_PG, so a deployed
 * Worker always uses Neon.
 */
export function serviceDb(service: Fetcher): Db {
  return {
    async read(queries) {
      const res = await service.fetch("http://test-pg/read", { method: "POST", body: JSON.stringify({ queries }) });
      const body = (await res.json()) as Row[][] | { error: string };
      if (!res.ok || !Array.isArray(body)) throw new Error(`database: ${(body as { error: string }).error}`);
      return body;
    },
  };
}

// Created on first use and kept for the life of this Worker copy. It holds
// only the connection settings, never any data between requests.
let db: Db | undefined;

export function getDb(): Db {
  if (db) return db;
  const testPg = (env as unknown as { TEST_PG?: Fetcher }).TEST_PG;
  if (testPg) return (db = serviceDb(testPg));
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not set (wrangler secret put DATABASE_URL)");
  return (db = neonDb(env.DATABASE_URL));
}
