import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, copyDemoData, readMigrations, type SqlClient } from "../../scripts/db.ts";
import { freshDatabase, pgliteClient, pgService } from "../pg-service.ts";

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
      "0001_flat_sales.sql",
      "0002_first_normal_form.sql",
      "0003_second_normal_form.sql",
      "0004_third_normal_form.sql",
      "0005_row_level_security.sql",
      "0006_tenancy.sql",
      "0007_pgvector.sql",
      "0008_vector_indexes.sql",
      "0009_company_playbook.sql",
      "0010_order_request_ref.sql",
      "0011_imports.sql",
      "0012_sales_reports.sql",
      "0013_report_tasks.sql",
      "0014_one_live_run_per_period.sql",
      "0015_event_outbox.sql",
      "0016_audit_log.sql",
      "0017_billing.sql",
    ]);
  });

  it("skip what already ran", async () => {
    const lines: string[] = [];
    expect(await applyMigrations(db, readMigrations(DIR), (l) => lines.push(l))).toEqual([]);
    expect(lines).toEqual(["nothing to apply: the database is up to date"]);
  });

  it("refuse to run when an applied file was edited", async () => {
    const edited = readMigrations(DIR).map((m, i) => (i === 1 ? { ...m, checksum: "edited" } : m));
    await expect(applyMigrations(db, edited, () => {})).rejects.toThrow(/0002_first_normal_form.sql was changed/);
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
    const m = readMigrations(DIR)[0]!;
    expect(m.sql).not.toContain("\r");
  });
});

describe("the flat spreadsheet (0001)", () => {
  it("has a year of sales for the demo company", async () => {
    expect(await one("SELECT count(*)::int AS rows, count(DISTINCT order_no)::int AS orders, min(order_date)::text AS first, max(order_date)::text AS last FROM staging.flat_sales")).toEqual({
      rows: 473,
      orders: 203,
      first: "2025-12-01",
      last: "2026-11-25",
    });
  });

  it("breaks 1NF: six rows hold two products in one cell", async () => {
    expect(await one("SELECT count(*)::int AS n FROM staging.flat_sales WHERE product LIKE '%;%'")).toEqual({ n: 6 });
  });
});

describe("normalizing (0002 to 0004)", () => {
  it("1NF splits the crowded cells: one row per product per order", async () => {
    expect(await one("SELECT count(*)::int AS n FROM staging.sales_1nf")).toEqual({ n: 473 + 6 });
  });

  it("2NF gives each order and each product one row", async () => {
    expect(await one("SELECT count(*)::int AS n FROM staging.orders_2nf")).toEqual({ n: 203 });
    expect(await one("SELECT count(*)::int AS n FROM staging.products_2nf")).toEqual({ n: 13 });
  });

  it("3NF stores each customer and each category once", async () => {
    expect(await one("SELECT count(*)::int AS customers FROM customers WHERE org_id = 'demo'")).toEqual({ customers: 12 });
    expect(await db.query("SELECT name, tax_rate_pct::float8 AS rate FROM categories WHERE org_id = 'demo' ORDER BY name")).toEqual([
      { name: "Cleaning supplies", rate: 18 },
      { name: "Electronics accessories", rate: 18 },
      { name: "Packaging", rate: 15 }, // not the one mistyped 17
      { name: "Stationery", rate: 10 },
    ]);
  });

  it("keeps the customer's current city (their newest order)", async () => {
    expect(await one("SELECT city FROM customers WHERE email = 'sales@mehran.example'")).toEqual({ city: "Karachi" });
  });

  it("loses no sale: revenue is the same before and after", async () => {
    const before = await one<{ r: string }>("SELECT sum(quantity * unit_price) AS r FROM staging.sales_1nf");
    const after = await one<{ r: string }>("SELECT sum(quantity * unit_price) AS r FROM order_items");
    expect(after.r).toBe(before.r);
    expect(Number(after.r)).toBe(4869800);
  });

  it("keeps the old price on old sales (the copy on purpose)", async () => {
    const rows = await db.query(
      `SELECT DISTINCT i.unit_price::float8 AS price, o.order_date >= '2026-07-01' AS after_july
       FROM order_items i JOIN orders o USING (org_id, order_id) JOIN products p USING (org_id, product_id)
       WHERE p.name = 'A4 copy paper (ream)' ORDER BY 1`,
    );
    expect(rows).toEqual([
      { price: 1450, after_july: false },
      { price: 1600, after_july: true },
    ]);
    expect(await one("SELECT list_price::float8 AS p FROM products WHERE name = 'A4 copy paper (ream)'")).toEqual({ p: 1600 });
  });

  it("can hold a product nobody has bought yet (no insert anomaly)", async () => {
    expect(await one("SELECT count(*)::int AS n FROM products p WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.org_id = p.org_id AND i.product_id = p.product_id)")).toEqual({ n: 1 });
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
    await copyDemoData(db, "org_other");
    // Order 1 exists in both companies; product 1 too. Pointing org_x's line at them fails.
    expect(await refused("INSERT INTO order_items VALUES ('org_x', 1, 1, 1, 10)")).toMatch(/foreign key/);
    expect(await refused("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ('org_x', 'SO-9', 1, '2026-01-01')")).toMatch(/foreign key/);
  });

  it("refuses a zero quantity, a negative price, an empty company or a bad email", async () => {
    expect(await refused("UPDATE order_items SET quantity = 0 WHERE org_id = 'demo' AND order_id = 1")).toMatch(/check constraint/);
    expect(await refused("UPDATE products SET list_price = -1 WHERE org_id = 'demo'")).toMatch(/check constraint/);
    expect(await refused("INSERT INTO categories (org_id, name, tax_rate_pct) VALUES ('', 'X', 1)")).toMatch(/check constraint/);
    expect(await refused("UPDATE customers SET email = 'nobody' WHERE org_id = 'demo'")).toMatch(/check constraint/);
    expect(await refused("UPDATE categories SET tax_rate_pct = 150 WHERE org_id = 'demo'")).toMatch(/check constraint|numeric field overflow/);
  });

  it("one email per customer within a company, but two companies may share a customer", async () => {
    expect(await refused("INSERT INTO customers (org_id, name, email, city) VALUES ('demo', 'Copy', 'sales@mehran.example', 'Karachi')")).toMatch(/unique/);
    expect(await refused("INSERT INTO customers (org_id, name, email, city) VALUES ('org_new', 'Mehran', 'sales@mehran.example', 'Karachi')")).toBe("accepted");
  });
});

describe("seeding a company", () => {
  it("copies the demo data once, keeping the IDs, and adds nothing the second time", async () => {
    const first = await copyDemoData(db, "org_seed");
    expect(first).toEqual({ categories: 4, customers: 12, products: 14, orders: 203, order_items: 479, "staging.flat_sales": 473 });
    const again = await copyDemoData(db, "org_seed");
    expect(Object.values(again).every((n) => n === 0)).toBe(true);
  });

  it("refuses the demo company itself and anything that isn't a company ID", async () => {
    await expect(copyDemoData(db, "demo")).rejects.toThrow(/Not a company ID/);
    await expect(copyDemoData(db, "x'; DROP TABLE orders; --")).rejects.toThrow(/Not a company ID/);
  });
});

describe("the test database service", () => {
  it("runs a read transaction as the connector, READ ONLY, so a write is refused", async () => {
    const post = (path: string, body: unknown) =>
      pgService(new Request(`http://test-pg/${path}`, { method: "POST", body: JSON.stringify(body) }));
    const { tx } = (await (await post("begin", { orgId: "demo", mode: "read" })).json()) as { tx: string };
    const who = (await (await post("query", { tx, text: "SELECT current_user AS u", params: [] })).json()) as { u: string }[];
    expect(who).toEqual([{ u: "mcp_connector" }]);
    const res = await post("query", { tx, text: "DELETE FROM orders", params: [] });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/read-only transaction/);
    await post("end", { tx, commit: false });
  });
});
