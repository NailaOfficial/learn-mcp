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
  // Step 07's tables: a settings row for each company, and a tenants row (the router's map).
  for (const [org, tier] of [[A, "shared"], [B, "enterprise"]] as const) {
    await db.exec("BEGIN");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
    await db.query("INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'test')", [org]);
    await db.query("INSERT INTO company_playbook (org_id, body, updated_by) VALUES ($1, 'Lead with revenue.', 'test')", [org]);
    // Step 12's tables: one import with one line for each company.
    await db.query("INSERT INTO imports (id, org_id, created_by, request_id, total_rows) VALUES ('import-' || md5($1), $1, 'test', 'req-1', 1)", [org]);
    await db.query("INSERT INTO import_rows (org_id, import_id, row_no) VALUES ($1, 'import-' || md5($1), 1)", [org]);
    // Step 13's table: one report run for each company.
    await db.query("INSERT INTO sales_reports (run_id, org_id, started_by, request_id, report_year) VALUES ('run-' || md5($1), $1, 'test', 'req-1', 2026)", [org]);
    // Step 15's table: one event for each company.
    await db.query("INSERT INTO event_outbox (org_id, event_id, name, data) VALUES ($1, 'order.created:SO-1001', 'order.created', '{}'::jsonb)", [org]);
    // Step 16's table: one audit row for each company.
    await db.query("INSERT INTO audit_log (org_id, user_id, tool, outcome) VALUES ($1, 'test', 'remove_member', 'asked')", [org]);
    // Step 20's tables: a plan row and a handled Stripe event for each company.
    await db.query("INSERT INTO company_billing (org_id, plan_code, status) VALUES ($1, 'team', 'active')", [org]);
    await db.query("INSERT INTO stripe_events (event_id, org_id, type, created_at, outcome) VALUES ('evt_' || md5($1), $1, 'checkout.session.completed', now(), 'applied')", [org]);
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
       WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging') AND c.relname <> 'billing_refs' ORDER BY 1`,
    );
    // Step 08 adds two tables (policy_passages, product_embeddings); step 10 adds company_playbook;
    // step 12 adds imports and import_rows; step 13 adds sales_reports; step 15 adds event_outbox; step 16 adds audit_log; step 20 adds company_billing and stripe_events
    // (billing_refs also has org_id but is reached only through two functions, tested below).
    expect(tables.length).toBe(22);
    for (const t of tables) expect(t, t.name).toMatchObject({ rls: true, forced: true });
    for (const t of BUSINESS_TABLES) expect(tables.map((x) => x.name.replace(/^public\./, ""))).toContain(t);
  });
});

describe("planted bugs: the matrix must catch each one", () => {
  it("bug 1: a tool query with no WHERE clause, on a table whose RLS was switched off", async () => {
    await db.exec("ALTER TABLE orders DISABLE ROW LEVEL SECURITY");
    try {
      const findings = await dataMatrix(db, A, B);
      expect(findings).toContainEqual(expect.objectContaining({ table: "orders", kind: "read-leak" }));
      expect(findings).toContainEqual(expect.objectContaining({ table: "orders", kind: "write-leak" }));
    } finally {
      await db.exec("ALTER TABLE orders ENABLE ROW LEVEL SECURITY");
    }
    // With RLS back on, the same no-WHERE query is harmless again.
    expect(await dataMatrix(db, A, B)).toEqual([]);
  });

  it("bug 2: a policy whose WITH CHECK lets any row in", async () => {
    await db.exec(`DROP POLICY tenant_isolation ON order_items;
      CREATE POLICY tenant_isolation ON order_items TO mcp_connector, CURRENT_USER
        USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (true)`);
    try {
      const findings = await dataMatrix(db, A, B);
      expect(findings).toEqual([expect.objectContaining({ table: "order_items", kind: "write-leak" })]);
    } finally {
      await db.exec(`DROP POLICY tenant_isolation ON order_items;
        CREATE POLICY tenant_isolation ON order_items TO mcp_connector, CURRENT_USER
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

  it("the connector can't TRUNCATE, change the schema, or read the migration log and the staging steps", async () => {
    for (const sql of [
      "TRUNCATE orders",
      "TRUNCATE staging.flat_sales",
      "CREATE TABLE public.sneaky (x int)",
      "CREATE VIEW public.all_orders AS SELECT * FROM orders",
      "ALTER TABLE orders DISABLE ROW LEVEL SECURITY",
      "DROP POLICY tenant_isolation ON orders",
      "SELECT * FROM schema_migrations",
      "SELECT * FROM staging.sales_1nf",
    ]) {
      expect(await asConnector(A, () => db.exec(sql)), sql).toMatch(/permission denied|must be owner/);
    }
  });

  it("nobody may TRUNCATE a business table, not even the owner", async () => {
    const rows = await db.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'staging') AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
         AND (has_table_privilege('mcp_connector', c.oid, 'TRUNCATE') OR c.relacl::text LIKE '%D%')`,
    );
    expect(rows).toEqual([]);
  });

  it("the only SECURITY DEFINER functions are the two narrow billing ones (step 20), and there is no view the connector could read around RLS", async () => {
    expect(
      await db.query(
        `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname IN ('public', 'staging') ORDER BY 1`,
      ),
    ).toEqual([{ proname: "billing_company_for_ref" }, { proname: "billing_register_ref" }]);
    expect(await db.query("SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'staging')")).toEqual([]);
  });

  it("set_config(..., true) ends with the transaction: the next one on the same connection has no company", async () => {
    await beginAsConnector(db, A, "read");
    expect(await db.query("SELECT current_setting('app.tenant_id', true) AS t")).toEqual([{ t: A }]);
    await db.exec("COMMIT");
    await db.exec("BEGIN; SET LOCAL ROLE mcp_connector");
    const [after] = await db.query<{ t: string | null; n: number }>(
      "SELECT nullif(current_setting('app.tenant_id', true), '') AS t, (SELECT count(*)::int FROM orders) AS n",
    );
    await db.exec("ROLLBACK");
    expect(after).toEqual({ t: null, n: 0 });
  });

  it("a row of another company is invisible, so 'not found' reads the same as a missing row", async () => {
    const [bOrder] = await asConnector(B, () => db.query<{ order_id: number }>("SELECT order_id FROM orders ORDER BY order_id DESC LIMIT 1")) as { order_id: number }[];
    const fromA = await asConnector(A, () => db.query("SELECT * FROM orders WHERE org_id = $1 AND order_id = $2", [B, bOrder!.order_id]));
    const missing = await asConnector(A, () => db.query("SELECT * FROM orders WHERE order_id = -1"));
    expect(fromA).toEqual([]);
    expect(missing).toEqual([]);
  });
});

describe("the narrow door for Stripe webhooks (step 20)", () => {
  it("the connector cannot read or write billing_refs directly", async () => {
    expect(await asConnector(A, () => db.query("SELECT * FROM billing_refs"))).toMatch(/permission denied/);
    expect(await asConnector(A, () => db.query("INSERT INTO billing_refs (ref, kind, org_id) VALUES ('cs_x', 'checkout', 'org_alpha')"))).toMatch(/permission denied/);
  });
  it("registers a ref only for the company the transaction is set to, and a ref can never be moved", async () => {
    await beginAsConnector(db, A, "write");
    await db.query("SELECT billing_register_ref('cs_test_1', 'checkout', 'team', 'user-a')");
    await db.exec("COMMIT");
    // Company B tries to claim the same session ID: ignored.
    await beginAsConnector(db, B, "write");
    await db.query("SELECT billing_register_ref('cs_test_1', 'checkout', 'business', 'user-b')");
    await db.exec("COMMIT");
    // The lookup needs no company set at all (a webhook has none) and returns the first company only.
    await beginAsConnector(db, null, "read");
    const rows = await db.query<{ org_id: string; plan_code: string }>("SELECT * FROM billing_company_for_ref('cs_test_1')");
    await db.exec("ROLLBACK");
    expect(rows).toEqual([{ org_id: A, plan_code: "team" }]);
  });
  it("refuses to register with no company set, and finds nothing for an unknown ref", async () => {
    expect(await asConnector(null, () => db.query("SELECT billing_register_ref('cs_none', 'checkout', 'team', 'u')"))).toMatch(/needs a company/);
    await beginAsConnector(db, null, "read");
    expect(await db.query("SELECT * FROM billing_company_for_ref('cs_unknown')")).toEqual([]);
    await db.exec("ROLLBACK");
  });
});
