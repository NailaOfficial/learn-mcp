import { env } from "cloudflare:workers";
import { Client } from "pg";

export type Row = Record<string, unknown>;

/** What a tool can do inside its transaction: run one statement with $1, $2... parameters. */
export interface Tx {
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
}

export type Mode = "read" | "write";

/**
 * The only way a tool reaches the business database. forTenant opens a
 * transaction, sets the company for that transaction only, runs the tool's
 * queries and commits (or rolls back on any error). Postgres row-level
 * security then filters every table to that company (book lessons 19.8, 19.9).
 */
export interface Db {
  forTenant<T>(orgId: string, mode: Mode, fn: (tx: Tx) => Promise<T>): Promise<T>;
}

/** The company goes in as a $1 parameter, never into the SQL text. */
export const SET_TENANT = "SELECT set_config('app.tenant_id', $1, true)";

/**
 * Production: node-postgres through Cloudflare Hyperdrive. Hyperdrive keeps a
 * pool of connections near Neon, so a new Client per request is cheap: it
 * talks to Hyperdrive, not straight to Neon. The connection string belongs to
 * the mcp_connector role (no BYPASSRLS, can't change the schema).
 *
 * set_config(..., true) is "local": it lasts until this transaction ends, so a
 * pooled connection reused by the next request never carries this company.
 */
export function hyperdriveDb(hyperdrive: Hyperdrive): Db {
  return {
    async forTenant(orgId, mode, fn) {
      const client = new Client({ connectionString: hyperdrive.connectionString });
      await client.connect();
      try {
        await client.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
        await client.query(SET_TENANT, [orgId]);
        const tx: Tx = { query: async (text, params = []) => (await client.query(text, params)).rows };
        const result = await fn(tx);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        await client.end().catch(() => {});
      }
    },
  };
}

/**
 * The same contract over a service binding. Only the tests use it:
 * vitest.config.ts adds a TEST_PG binding backed by PGlite (real Postgres in
 * memory) that logs in as mcp_connector, like Hyperdrive does. wrangler.jsonc
 * never defines TEST_PG, so a deployed Worker always uses Hyperdrive.
 */
export function serviceDb(service: Fetcher): Db {
  const call = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await service.fetch(`http://test-pg/${path}`, { method: "POST", body: JSON.stringify(body) });
    const out = (await res.json()) as T | { error: string; code?: string };
    if (!res.ok) {
      const e = out as { error: string; code?: string };
      throw Object.assign(new Error(e.error), { code: e.code });
    }
    return out as T;
  };
  return {
    async forTenant(orgId, mode, fn) {
      const { tx } = await call<{ tx: string }>("begin", { orgId, mode });
      try {
        const result = await fn({ query: (text, params = []) => call("query", { tx, text, params }) });
        await call("end", { tx, commit: true });
        return result;
      } catch (error) {
        await call("end", { tx, commit: false }).catch(() => {});
        throw error;
      }
    },
  };
}

// Created on first use; it holds only connection settings, never data.
let db: Db | undefined;

export function getDb(): Db {
  if (db) return db;
  const testPg = (env as unknown as { TEST_PG?: Fetcher }).TEST_PG;
  return (db = testPg ? serviceDb(testPg) : hyperdriveDb(env.HYPERDRIVE));
}

/** Postgres error codes we turn into clear tool messages. */
export function pgCode(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}
