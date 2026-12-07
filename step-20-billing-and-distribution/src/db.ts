import { env } from "cloudflare:workers";
import { Client } from "pg";
import { span } from "./trace";
import { DB_BINDINGS, type DbBinding, type TenantContext, type Tier } from "./tenant";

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
    forTenant: (orgId, mode, fn) => span("db.transaction", { "db.mode": mode, "tenant.org": orgId }, () => hyperdriveTransaction(hyperdrive, orgId, mode, fn)),
  };
}

async function hyperdriveTransaction<T>(hyperdrive: Hyperdrive, orgId: string, mode: Mode, fn: (tx: Tx) => Promise<T>): Promise<T> {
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

// ------------------------------------------------------------ the router

/**
 * The tenant router (book lesson 19.7): the one place that turns a company
 * into a database. Shared-tier companies use the shared Hyperdrive config;
 * an enterprise company uses its own Hyperdrive config, pointing at its own
 * Neon database. Both go through forTenant, so row-level security still
 * applies inside a dedicated database (a second lock, not the only one).
 * Tools get a Db from dbFor(ctx) and never learn which tier they are on.
 */
const clients = new Map<DbBinding, Db>();

export function getDb(binding: DbBinding = "HYPERDRIVE"): Db {
  const found = clients.get(binding);
  if (found) return found;
  // Tests only: vitest.config.ts maps each Hyperdrive binding to a PGlite
  // service (TEST_PG, TEST_PG_ENTERPRISE). wrangler.jsonc never defines these.
  const services = env as unknown as Record<string, Fetcher | undefined>;
  const test = services[binding.replace("HYPERDRIVE", "TEST_PG")];
  const db = test ? serviceDb(test) : hyperdriveDb(env[binding]);
  clients.set(binding, db);
  return db;
}

export function dbFor(ctx: Pick<TenantContext, "dbBinding">): Db {
  return getDb(ctx.dbBinding);
}

/** Which tier and database a company is on. No row in the shared database's tenants table: shared. */
export async function lookupTier(orgId: string): Promise<{ tier: Tier; dbBinding: DbBinding }> {
  const [row] = await getDb("HYPERDRIVE").forTenant(orgId, "read", (tx) =>
    tx.query<{ tier: Tier; db_binding: DbBinding }>("SELECT tier, db_binding FROM tenants WHERE org_id = $1", [orgId]),
  );
  if (row && DB_BINDINGS.includes(row.db_binding)) return { tier: row.tier, dbBinding: row.db_binding };
  return { tier: "shared", dbBinding: "HYPERDRIVE" };
}

/** Postgres error codes we turn into clear tool messages. */
export function pgCode(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}
