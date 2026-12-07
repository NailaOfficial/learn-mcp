import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData, type SqlClient } from "../../scripts/db.ts";
import { BUSINESS_TABLES, dataMatrix } from "../matrix.ts";
import { beginAsConnector, freshDatabase } from "../pg-service.ts";

let db: SqlClient;
const A = "org_alpha";
const B = "org_beta";

/** Runs SQL as the connector for one company (null: none set) and rolls back. */
async function asConnector<T>(orgId: string | null, work: () => Promise<T>): Promise<T | string> {
  await beginAsConnector(db, orgId, "write");
  try {
    return await work();
  } catch (error) {
    return (error as Error).message;
  } finally {
    await db.exec("ROLLBACK");
  }
}

beforeAll(async () => {
  ({ db } = await freshDatabase());
  await copyDemoData(db, A);
  await copyDemoData(db, B);
  // The other tables: a settings row, a playbook, an audit row and a tenants row (the router's map) for each company.
  for (const [org, tier] of [[A, "shared"], [B, "enterprise"]] as const) {
    await db.exec("BEGIN");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
    await db.query("INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'test')", [org]);
    await db.query("INSERT INTO company_playbook (org_id, body, updated_by) VALUES ($1, 'Lead with the low-stock count.', 'test')", [org]);
    await db.query("INSERT INTO audit_log (org_id, user_id, tool, outcome) VALUES ($1, 'test', 'cancel_purchase_order', 'asked')", [org]);
    await db.query(
      tier === "enterprise"
        ? "INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')"
        : "INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, 'shared', 'HYPERDRIVE')",
      [org],
    );
    await db.exec("COMMIT");
  }
});

describe("the data matrix (lesson 19.12)", () => {
  it("finds nothing: each company sees, changes and writes only its own rows, in every table", async () => {
    expect(await dataMatrix(db, A, B)).toEqual([]);
    expect(await dataMatrix(db, B, A)).toEqual([]);
  });

  it("covers every table that holds a company's rows (a new table without RLS fails here)", async () => {
    const tables = await db.query<{ name: string; rls: boolean; forced: boolean }>(
      `SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
       WHERE c.relkind = 'r' AND n.nspname = 'public' ORDER BY 1`,
    );
    expect(tables.map((t) => t.name).sort()).toEqual(BUSINESS_TABLES.map((t) => `public.${t}`).sort());
    for (const t of tables) expect(t, t.name).toMatchObject({ rls: true, forced: true });
  });
});

describe("planted bugs: the matrix must catch each one", () => {
  it("bug 1: a tool query with no WHERE clause, on a table whose RLS was switched off", async () => {
    await db.exec("ALTER TABLE products DISABLE ROW LEVEL SECURITY");
    try {
      const findings = await dataMatrix(db, A, B);
      expect(findings).toContainEqual(expect.objectContaining({ table: "products", kind: "read-leak" }));
      expect(findings).toContainEqual(expect.objectContaining({ table: "products", kind: "write-leak" }));
    } finally {
      await db.exec("ALTER TABLE products ENABLE ROW LEVEL SECURITY");
    }
    // With RLS back on, the same no-WHERE query is harmless again.
    expect(await dataMatrix(db, A, B)).toEqual([]);
  });

  it("bug 2: a policy whose WITH CHECK lets any row in", async () => {
    await db.exec(`DROP POLICY tenant_isolation ON po_lines;
      CREATE POLICY tenant_isolation ON po_lines TO mcp_connector, CURRENT_USER
        USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (true)`);
    try {
      const findings = await dataMatrix(db, A, B);
      expect(findings).toEqual([expect.objectContaining({ table: "po_lines", kind: "write-leak" })]);
    } finally {
      await db.exec(`DROP POLICY tenant_isolation ON po_lines;
        CREATE POLICY tenant_isolation ON po_lines TO mcp_connector, CURRENT_USER
          USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true))`);
    }
    expect(await dataMatrix(db, A, B)).toEqual([]);
  });

  it("bug 3: a query outside forTenant (no company set) fails closed: it sees nothing, and the matrix flags it", async () => {
    const findings = await dataMatrix(db, A, B, null);
    expect(findings.every((f) => f.kind === "sees-nothing")).toBe(true);
    expect(findings.map((f) => f.table)).toEqual([...BUSINESS_TABLES]);
  });
});

describe("what row-level security doesn't cover (lesson 19.10)", () => {
  it("the connector has no BYPASSRLS and isn't a superuser", async () => {
    expect(await db.query("SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'mcp_connector'")).toEqual([
      { rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false },
    ]);
  });

  it("the connector can't TRUNCATE, change the schema, or read the migration log", async () => {
    for (const sql of [
      "TRUNCATE products",
      "TRUNCATE stock_movements",
      "CREATE TABLE public.sneaky (x int)",
      "CREATE VIEW public.all_products AS SELECT * FROM products",
      "ALTER TABLE products DISABLE ROW LEVEL SECURITY",
      "DROP POLICY tenant_isolation ON products",
      "SELECT * FROM schema_migrations",
    ]) {
      expect(await asConnector(A, () => db.exec(sql)), sql).toMatch(/permission denied|must be owner/);
    }
  });

  it("stock history is append-only for the connector: it can add movements, never change or delete them", async () => {
    expect(await asConnector(A, () => db.exec("UPDATE stock_movements SET qty_change = 1"))).toMatch(/permission denied/);
    expect(await asConnector(A, () => db.exec("DELETE FROM stock_movements"))).toMatch(/permission denied/);
    expect(await asConnector(A, () => db.exec("DELETE FROM audit_log"))).toMatch(/permission denied/);
  });

  it("nobody may TRUNCATE a business table, not even the owner", async () => {
    const rows = await db.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
         AND (has_table_privilege('mcp_connector', c.oid, 'TRUNCATE') OR c.relacl::text LIKE '%D%')`,
    );
    expect(rows).toEqual([]);
  });

  it("there is no SECURITY DEFINER function and no view the connector could read around RLS", async () => {
    expect(await db.query("SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.prosecdef AND n.nspname = 'public'")).toEqual([]);
    expect(await db.query("SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('v', 'm') AND n.nspname = 'public'")).toEqual([]);
  });

  it("set_config(..., true) ends with the transaction: the next one on the same connection has no company", async () => {
    await beginAsConnector(db, A, "read");
    expect(await db.query("SELECT current_setting('app.tenant_id', true) AS t")).toEqual([{ t: A }]);
    await db.exec("COMMIT");
    await db.exec("BEGIN; SET LOCAL ROLE mcp_connector");
    const [after] = await db.query<{ t: string | null; n: number }>(
      "SELECT nullif(current_setting('app.tenant_id', true), '') AS t, (SELECT count(*)::int FROM products) AS n",
    );
    await db.exec("ROLLBACK");
    expect(after).toEqual({ t: null, n: 0 });
  });

  it("a row of another company is invisible, so 'not found' reads the same as a missing row", async () => {
    const [bProduct] = (await asConnector(B, () => db.query<{ product_id: number }>("SELECT product_id FROM products ORDER BY product_id DESC LIMIT 1"))) as { product_id: number }[];
    const fromA = await asConnector(A, () => db.query("SELECT * FROM products WHERE org_id = $1 AND product_id = $2", [B, bProduct!.product_id]));
    const missing = await asConnector(A, () => db.query("SELECT * FROM products WHERE product_id = -1"));
    expect(fromA).toEqual([]);
    expect(missing).toEqual([]);
  });
});
