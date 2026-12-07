/**
 * Shared by the migrate and seed scripts (run with Node on your computer) and
 * by the database tests (run against PGlite, an in-memory Postgres).
 * Nothing here runs inside the Worker.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PRODUCTS, SUPPLIERS } from "../data/demo-inventory.ts";

/** The two things the scripts need from a Postgres connection. */
export interface SqlClient {
  /** Runs SQL text that may hold several statements, with no parameters. */
  exec(sql: string): Promise<void>;
  /** Runs one statement with $1, $2... parameters and returns its rows. */
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export type Migration = { version: string; file: string; sql: string; checksum: string };

/**
 * Reads db/migrations/NNNN_name.sql in order. Line endings are normalized, so
 * the checksum is the same on Windows (where Git may write CRLF) and Linux.
 */
export function readMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((file) => {
      const sql = readFileSync(join(dir, file), "utf8").replace(/\r\n/g, "\n");
      return { version: file.slice(0, 4), file, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}

/**
 * Applies the migrations that haven't run yet, each in its own transaction,
 * and records them in schema_migrations. Safe to run again: applied ones are
 * skipped. If an applied file was edited afterwards, it stops, because the
 * database no longer matches the file (never edit an applied migration; write
 * a new one).
 */
export async function applyMigrations(db: SqlClient, migrations: Migration[], log: (line: string) => void = console.log) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    text PRIMARY KEY,
    file       text NOT NULL,
    checksum   text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const done = new Map(
    (await db.query<{ version: string; checksum: string }>("SELECT version, checksum FROM schema_migrations")).map((r) => [
      r.version,
      r.checksum,
    ]),
  );
  const applied: string[] = [];
  for (const m of migrations) {
    const previous = done.get(m.version);
    if (previous) {
      if (previous !== m.checksum) {
        throw new Error(`${m.file} was changed after it was applied. Put the change in a new migration instead.`);
      }
      continue;
    }
    // version, file and checksum come from our own file names and a hex hash,
    // never from user input, so writing them into the SQL text is safe.
    try {
      await db.exec(
        `BEGIN;
         SELECT pg_advisory_xact_lock(5005); -- one migration run at a time
         ${m.sql}
         ;INSERT INTO schema_migrations (version, file, checksum) VALUES ('${m.version}', '${m.file}', '${m.checksum}');
         COMMIT;`,
      );
    } catch (error) {
      await db.exec("ROLLBACK").catch(() => {});
      throw new Error(`${m.file} failed, nothing from it was kept: ${(error as Error).message}`);
    }
    applied.push(m.file);
    log(`applied ${m.file}`);
  }
  if (applied.length === 0) log("nothing to apply: the database is up to date");
  return applied;
}

/** Company IDs from Better Auth are short letters, digits, - and _. */
export const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Puts the sample inventory (data/demo-inventory.ts) into one company, so a signed-in user sees it.
 * Run again, it adds nothing (suppliers and products are found by name and SKU first); the opening
 * counts and sales are added once, only when the company has no stock movements yet.
 *
 * Row-level security is forced, even for the owner: the transaction sees only the company set with
 * set_config, so every row below lands in that company and no other.
 */
export async function copyDemoData(db: SqlClient, orgId: string): Promise<Record<string, number>> {
  if (!ORG_ID.test(orgId)) throw new Error(`Not a company ID: ${orgId}`);
  const counts: Record<string, number> = { suppliers: 0, products: 0, stock_movements: 0, purchase_orders: 0 };
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const s of SUPPLIERS) {
      const [r] = await db.query<{ n: number }>(
        `WITH i AS (INSERT INTO suppliers (org_id, name, email, lead_time_days, note) VALUES ($1, $2, $3, $4, $5)
                    ON CONFLICT (org_id, name) DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM i`,
        [orgId, s.name, s.email, s.lead, s.note],
      );
      counts.suppliers! += r?.n ?? 0;
    }
    for (const p of PRODUCTS) {
      const [r] = await db.query<{ n: number }>(
        `WITH i AS (INSERT INTO products (org_id, sku, name, unit, supplier_id, unit_cost, reorder_point, reorder_qty)
                    SELECT $1, $2, $3, $4, supplier_id, $6, $7, $8 FROM suppliers WHERE org_id = $1 AND name = $5
                    ON CONFLICT (org_id, sku) DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM i`,
        [orgId, p.sku, p.name, p.unit, p.supplier, p.cost, p.reorderPoint, p.reorderQty],
      );
      counts.products! += r?.n ?? 0;
    }
    const [{ n: have } = { n: 0 }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1", [orgId]);
    if (have === 0) {
      for (const p of PRODUCTS) {
        await db.query(
          `INSERT INTO stock_movements (org_id, product_id, qty_change, reason, note, moved_at, created_by)
           SELECT $1, product_id, $3, 'adjustment', 'Opening count', now() - interval '31 days', 'seed' FROM products WHERE org_id = $1 AND sku = $2`,
          [orgId, p.sku, p.opening],
        );
        counts.stock_movements! += 1;
        // The month's sales as three sales on different days, so the history is not one lump.
        const parts = [Math.ceil(p.sold / 2), Math.floor(p.sold / 3)];
        parts.push(p.sold - parts[0]! - parts[1]!);
        for (const [k, qty] of parts.entries()) {
          if (qty <= 0) continue;
          await db.query(
            `INSERT INTO stock_movements (org_id, product_id, qty_change, reason, moved_at, created_by)
             SELECT $1, product_id, $3, 'sale', now() - ($4 || ' days')::interval, 'seed' FROM products WHERE org_id = $1 AND sku = $2`,
            [orgId, p.sku, -qty, String(25 - k * 9)],
          );
          counts.stock_movements! += 1;
        }
      }
      // One order already sent to a supplier, so the demo has a purchase order to receive.
      await db.query(
        `WITH po AS (INSERT INTO purchase_orders (org_id, po_no, supplier_id, status, created_by, submitted_at, created_at, request_ref)
                     SELECT $1, 'PO-1001', supplier_id, 'submitted', 'seed', now() - interval '2 days', now() - interval '3 days', 'seed-po-1001'
                     FROM suppliers WHERE org_id = $1 AND name = 'Karachi Paper Mills' RETURNING po_id)
         INSERT INTO po_lines (org_id, po_id, product_id, quantity, unit_cost)
         SELECT $1, po.po_id, p.product_id, 500, p.unit_cost FROM po, products p WHERE p.org_id = $1 AND p.sku = 'PAP-A4-80'`,
        [orgId],
      );
      counts.purchase_orders = 1;
    }
    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => {});
    throw error;
  }
  return counts;
}

/** DATABASE_URL from the environment, or from this step's .dev.vars file. */
export function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = join(import.meta.dirname, "..", ".dev.vars");
  if (existsSync(file)) {
    const line = readFileSync(file, "utf8")
      .split(/\r?\n/)
      .find((l: string) => l.startsWith("DATABASE_URL="));
    if (line) return line.slice("DATABASE_URL=".length).trim().replace(/^"(.*)"$/, "$1");
  }
  throw new Error("DATABASE_URL is not set. Add it to .dev.vars (see .dev.vars.example).");
}
