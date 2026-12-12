import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, copyDemoData, readMigrations, type SqlClient } from "../../scripts/db.ts";
import { PRODUCTS, SUPPLIERS } from "../../data/demo-inventory.ts";
import { beginAsConnector, freshDatabase, pgliteClient, pgService } from "../pg-service.ts";

const DIR = join(import.meta.dirname, "..", "..", "db", "migrations");

let db: SqlClient;
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params))[0]!;

beforeAll(async () => {
  ({ db } = await freshDatabase());
});

describe("migrations", () => {
  it("are numbered files applied in order and recorded once", async () => {
    const rows = await db.query<{ version: string; file: string }>("SELECT version, file FROM schema_migrations ORDER BY version");
    expect(rows.map((r) => r.file)).toEqual([
      "0001_roles_tenants_settings.sql",
      "0002_inventory.sql",
      "0003_company_playbook.sql",
      "0004_audit_log.sql",
      "0005_damaged_stock.sql",
      "0006_no_edit_of_rates.sql",
    ]);
  });

  it("skip what already ran", async () => {
    const lines: string[] = [];
    expect(await applyMigrations(db, readMigrations(DIR), (l) => lines.push(l))).toEqual([]);
    expect(lines).toEqual(["nothing to apply: the database is up to date"]);
  });

  it("refuse to run when an applied file was edited", async () => {
    const edited = readMigrations(DIR).map((m, i) => (i === 1 ? { ...m, checksum: "edited" } : m));
    await expect(applyMigrations(db, edited, () => {})).rejects.toThrow(/0002_inventory.sql was changed/);
  });

  it("keep nothing from a migration that fails halfway", async () => {
    const pg = new PGlite();
    const fresh = pgliteClient(pg);
    const bad = { version: "0001", file: "0001_bad.sql", checksum: "x", sql: "CREATE TABLE half (id int); SELECT 1/0;" };
    await expect(applyMigrations(fresh, [bad], () => {})).rejects.toThrow(/0001_bad.sql failed/);
    expect((await fresh.query("SELECT to_regclass('half') AS t"))[0]).toEqual({ t: null });
    expect(await fresh.query("SELECT * FROM schema_migrations")).toEqual([]);
  });

  it("read the same checksum whatever the line endings", () => {
    expect(readMigrations(DIR)[0]!.sql).not.toContain("\r");
  });
});

describe("the design (third normal form)", () => {
  it("stores no stock number: on hand is the sum of movements, so it can't disagree with the history", async () => {
    const cols = await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'products'");
    expect(cols.map((c) => c.column_name)).not.toContain("on_hand");
    expect(cols.map((c) => c.column_name)).not.toContain("quantity");
  });

  it("keeps a supplier's lead time in one place (suppliers), not on every product", async () => {
    const cols = await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'products'");
    expect(cols.map((c) => c.column_name)).not.toContain("lead_time_days");
  });
});

describe("constraints keep the data honest", () => {
  // Each check runs in a transaction that is rolled back, so it changes nothing.
  async function refused(sql: string): Promise<string> {
    await db.exec("BEGIN");
    try {
      await db.exec(sql);
      return "accepted";
    } catch (error) {
      return (error as Error).message;
    } finally {
      await db.exec("ROLLBACK");
    }
  }

  it("a row can't point at another company's row (the company is in every foreign key)", async () => {
    await copyDemoData(db, "org_a");
    // org_x has no suppliers, so a product that points at supplier 1 (which org_a has) is refused.
    expect(await refused("INSERT INTO products (org_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty) VALUES ('org_x', 'X-1', 'X', 1, 1, 1, 1)")).toMatch(/foreign key/);
    expect(await refused("INSERT INTO po_lines VALUES ('org_x', 1, 1, 5, 10)")).toMatch(/foreign key/);
  });

  it("refuses a zero or negative reorder quantity, a negative cost, an empty company, a bad SKU or a bad e-mail", async () => {
    expect(await refused("UPDATE products SET reorder_qty = 0 WHERE org_id = 'org_a'")).toMatch(/check constraint/);
    expect(await refused("UPDATE products SET unit_cost = -1 WHERE org_id = 'org_a'")).toMatch(/check constraint/);
    expect(await refused("INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES ('', 'X', 'a@b.c', 1)")).toMatch(/check constraint/);
    expect(await refused("UPDATE suppliers SET email = 'nobody' WHERE org_id = 'org_a'")).toMatch(/check constraint/);
    expect(await refused("UPDATE products SET sku = 'bad sku!' WHERE org_id = 'org_a'")).toMatch(/check constraint/);
  });

  it("a stock movement's sign must match its reason, and only a receipt has a purchase order", async () => {
    const pid = (await one<{ product_id: number }>("SELECT product_id FROM products WHERE org_id = 'org_a' LIMIT 1")).product_id;
    const ins = (qty: number, reason: string, po: string) =>
      `INSERT INTO stock_movements (org_id, product_id, qty_change, reason, po_id, created_by) VALUES ('org_a', ${pid}, ${qty}, '${reason}', ${po}, 't')`;
    expect(await refused(ins(5, "sale", "NULL"))).toMatch(/check constraint/);
    expect(await refused(ins(-5, "receipt", "NULL"))).toMatch(/check constraint/);
    expect(await refused(ins(0, "adjustment", "NULL"))).toMatch(/check constraint/);
    expect(await refused(ins(5, "adjustment", "1"))).toMatch(/check constraint/);
    expect(await refused(ins(-3, "sale", "NULL"))).toBe("accepted");
  });

  it("a purchase order that was submitted must say when", async () => {
    expect(await refused("INSERT INTO purchase_orders (org_id, po_no, supplier_id, status, created_by) SELECT 'org_a', 'PO-9', supplier_id, 'submitted', 't' FROM suppliers WHERE org_id = 'org_a' LIMIT 1")).toMatch(/check constraint/);
  });

  it("one SKU per product within a company, but two companies may use the same SKU", async () => {
    expect(await refused("INSERT INTO products (org_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty) SELECT org_id, sku, 'Copy', supplier_id, 1, 1, 1 FROM products WHERE org_id = 'org_a' LIMIT 1")).toMatch(/unique/);
    await copyDemoData(db, "org_b");
    expect((await one<{ n: number }>("SELECT count(*)::int AS n FROM products WHERE sku = 'PAP-A4-80'")).n).toBe(2);
  });
});

describe("seeding a company", () => {
  it("adds the sample inventory once and nothing the second time", async () => {
    const first = await copyDemoData(db, "org_seed");
    expect(first).toEqual({ suppliers: SUPPLIERS.length, products: PRODUCTS.length, stock_movements: expect.any(Number), purchase_orders: 1 });
    const again = await copyDemoData(db, "org_seed");
    expect(again).toEqual({ suppliers: 0, products: 0, stock_movements: 0, purchase_orders: 0 });
  });

  it("on hand is opening minus sold, as the data file says", async () => {
    await beginAsConnector(db, "org_seed", "read");
    const rows = await db.query<{ sku: string; on_hand: number }>(
      "SELECT p.sku, COALESCE(sum(m.qty_change), 0)::int AS on_hand FROM products p LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id GROUP BY p.sku ORDER BY p.sku",
    );
    await db.exec("ROLLBACK");
    expect(rows).toEqual([...PRODUCTS].sort((a, b) => (a.sku < b.sku ? -1 : 1)).map((p) => ({ sku: p.sku, on_hand: p.opening - p.sold })));
  });

  it("refuses anything that isn't a company ID", async () => {
    await expect(copyDemoData(db, "x'; DROP TABLE products; --")).rejects.toThrow(/Not a company ID/);
  });
});

describe("the test database service", () => {
  it("runs a read transaction as the connector, READ ONLY, so a write is refused", async () => {
    const post = (path: string, body: unknown) =>
      pgService(new Request(`http://test-pg/${path}`, { method: "POST", body: JSON.stringify(body) }));
    const { tx } = (await (await post("begin", { orgId: "org_a", mode: "read" })).json()) as { tx: string };
    const who = (await (await post("query", { tx, text: "SELECT current_user AS u", params: [] })).json()) as { u: string }[];
    expect(who).toEqual([{ u: "mcp_connector" }]);
    const res = await post("query", { tx, text: "UPDATE products SET unit_cost = 1", params: [] });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/read-only transaction/);
    await post("end", { tx, commit: false });
  });
});
