/**
 * Runs in Node, inside the vitest process (not in the Worker). It gives the
 * Worker tests a real Postgres: PGlite, Postgres compiled to WebAssembly, in
 * memory, with our real migrations applied. The Worker reaches it through the
 * TEST_PG service binding (see vitest.config.ts and serviceDb in src/db.ts).
 *
 * Like Hyperdrive in production, every transaction runs as mcp_connector, so
 * the row-level security policies apply exactly as they do on Neon.
 */
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { applyMigrations, copyDemoData, readMigrations, type SqlClient } from "../scripts/db.ts";
import { loadKnowledge, type PolicyKind } from "../scripts/knowledge.ts";
import { testEmbedder } from "../src/embedding.ts";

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
  // pgvector, compiled into PGlite as an extension, so migration 0007 can CREATE EXTENSION vector.
  const pg = new PGlite({ extensions: { vector } });
  const db = pgliteClient(pg);
  await applyMigrations(db, readMigrations(join(import.meta.dirname, "..", "db", "migrations")), () => {});
  return { pg, db };
}

/**
 * Opens a transaction as the connector, with the company set, exactly as
 * forTenant does in production: BEGIN, then set_config(..., true).
 * orgId null means "no company set" (a query outside forTenant).
 */
export async function beginAsConnector(db: SqlClient, orgId: string | null, mode: "read" | "write") {
  await db.exec(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
  await db.exec("SET LOCAL ROLE mcp_connector");
  if (orgId !== null) await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/**
 * A TEST_PG service: one in-memory database. vitest.config.ts makes two, the
 * shared tenant database (TEST_PG) and the dedicated one (TEST_PG_ENTERPRISE),
 * like the two Neon databases behind the two Hyperdrive configs.
 *   POST /begin {orgId, mode}       -> {tx}  (waits its turn, then BEGIN as the connector)
 *   POST /query {tx, text, params}  -> rows
 *   POST /end   {tx, commit}        -> {}    (COMMIT or ROLLBACK, then the next one may start)
 *   POST /seed  {orgId}             -> counts, like npm run db:seed
 *   POST /knowledge {orgId, kind}   -> counts, like npm run embed (with the test embedder)
 *   POST /set-tier {orgId, tier}    -> {}    like npm run tenant:set-tier (owner, shared database)
 */
export function makePgService(): (request: Request) => Promise<Response> {
  let ready: Promise<{ pg: PGlite; db: SqlClient }> | undefined;
  // PGlite is one connection, so transactions take turns. Each waits for the one before.
  let queue: Promise<void> = Promise.resolve();
  const open = new Map<string, { release: () => void; timer: ReturnType<typeof setTimeout> }>();

  async function finish(db: SqlClient, tx: string, commit: boolean) {
    const t = open.get(tx);
    if (!t) return;
    open.delete(tx);
    clearTimeout(t.timer);
    try {
      await db.exec(commit ? "COMMIT" : "ROLLBACK");
    } finally {
      t.release();
    }
  }

  function takeTurn(): Promise<() => void> {
    const turn = queue;
    let release!: () => void;
    queue = new Promise<void>((r) => (release = r));
    return turn.then(() => release);
  }

  async function runAlone<T>(work: () => Promise<T>): Promise<T> {
    const release = await takeTurn();
    try {
      return await work();
    } finally {
      release();
    }
  }

  return async function pgService(request: Request): Promise<Response> {
    ready ??= freshDatabase();
    const { db } = await ready;
    const path = new URL(request.url).pathname;
    const body = (await request.json()) as Record<string, unknown>;
    try {
      if (path === "/seed") return Response.json(await runAlone(() => copyDemoData(db, body.orgId as string)));
      if (path === "/knowledge") {
        return Response.json(await runAlone(() => loadKnowledge(db, body.orgId as string, body.kind as PolicyKind, testEmbedder)));
      }
      if (path === "/set-tier") {
        await runAlone(async () => {
          await db.exec("BEGIN");
          await db.query("SELECT set_config('app.tenant_id', $1, true)", [body.orgId]);
          await db.query(
            body.tier === "enterprise"
              ? "INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE') ON CONFLICT (org_id) DO NOTHING"
              : "DELETE FROM tenants WHERE org_id = $1",
            [body.orgId],
          );
          await db.exec("COMMIT");
        });
        return Response.json({});
      }
      if (path === "/begin") {
        const release = await takeTurn();
        const tx = crypto.randomUUID();
        // A test that never ends its transaction must not block every other test.
        const timer = setTimeout(() => void finish(db, tx, false), 10_000);
        open.set(tx, { release, timer });
        try {
          await beginAsConnector(db, body.orgId as string, body.mode as "read" | "write");
        } catch (error) {
          await finish(db, tx, false);
          throw error;
        }
        return Response.json({ tx });
      }
      if (path === "/query") {
        if (!open.has(body.tx as string)) throw new Error("no such transaction");
        return Response.json(await db.query(body.text as string, (body.params as unknown[]) ?? []));
      }
      if (path === "/end") {
        await finish(db, body.tx as string, Boolean(body.commit));
        return Response.json({});
      }
      return Response.json({ error: "unknown path" }, { status: 404 });
    } catch (error) {
      const e = error as { message: string; code?: string };
      return Response.json({ error: e.message, code: e.code }, { status: 500 });
    }
  };
}

/** The shared database's service, also used directly by the database tests. */
export const pgService = makePgService();
