/**
 * Shared by the migrate and seed scripts (run with Node on your computer) and
 * by the database tests (run against PGlite, an in-memory Postgres).
 * Nothing here runs inside the Worker.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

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

// Parents before children, so foreign keys are satisfied.
const COPY_ORDER: { table: string; columns: string }[] = [
  { table: "categories", columns: "category_id, name, tax_rate_pct" },
  { table: "customers", columns: "customer_id, name, email, city" },
  { table: "products", columns: "product_id, name, category_id, list_price" },
  { table: "orders", columns: "order_id, order_no, customer_id, order_date" },
  { table: "order_items", columns: "order_id, product_id, quantity, unit_price" },
  {
    table: "staging.flat_sales",
    columns:
      "row_no, order_no, order_date, customer_name, customer_email, customer_city, product, category, category_tax_rate, unit_price, quantity",
  },
];

/**
 * Copies the demo company's sample data into one company, so a signed-in
 * user sees it. Because every key starts with org_id, the copied rows can
 * keep the same IDs. Running it twice adds nothing (ON CONFLICT DO NOTHING).
 *
 * From step 06 row-level security is forced, even for the owner: a
 * transaction sees only the company set with set_config. So it reads the demo
 * rows as "demo" into temporary tables, then switches to the new company and
 * inserts them.
 */
export async function copyDemoData(db: SqlClient, orgId: string): Promise<Record<string, number>> {
  if (!ORG_ID.test(orgId) || orgId === "demo") throw new Error(`Not a company ID: ${orgId}`);
  const counts: Record<string, number> = {};
  const temp = (table: string) => `copy_${table.replace(".", "_")}`;
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', 'demo', true)");
    for (const { table, columns } of COPY_ORDER) {
      await db.exec(`CREATE TEMP TABLE ${temp(table)} ON COMMIT DROP AS SELECT ${columns} FROM ${table} WHERE org_id = 'demo'`);
    }
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const { table, columns } of COPY_ORDER) {
      // Table and column names are our constants above; the company goes in as $1.
      const [row] = await db.query<{ n: number }>(
        `WITH copied AS (
           INSERT INTO ${table} (org_id, ${columns})
           SELECT $1, ${columns} FROM ${temp(table)}
           ON CONFLICT DO NOTHING
           RETURNING 1
         ) SELECT count(*)::int AS n FROM copied`,
        [orgId],
      );
      counts[table] = row?.n ?? 0;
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
