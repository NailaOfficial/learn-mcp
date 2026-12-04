import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData, type SqlClient } from "../../scripts/db.ts";
import { listFormOptions } from "../../src/orders.ts";
import { beginAsConnector, freshDatabase } from "../pg-service.ts";

/**
 * The order form (step 09) offers the company's own customers and products.
 * Company B has a customer and a product that company A must never be offered.
 */
let db: SqlClient;
const A = "org_alpha";
const B = "org_beta";

async function optionsFor(orgId: string) {
  await beginAsConnector(db, orgId, "read");
  try {
    return await listFormOptions(db, orgId);
  } finally {
    await db.exec("ROLLBACK");
  }
}

beforeAll(async () => {
  ({ db } = await freshDatabase());
  await copyDemoData(db, A);
  await copyDemoData(db, B);
  // Only company B has these two rows (the owner connection is not subject to the policies).
  await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Beta Secret Traders', 'beta@secret.example', 'Lahore')", [B]);
  const [category] = await db.query<{ category_id: number }>("SELECT category_id FROM categories WHERE org_id = $1 LIMIT 1", [B]);
  await db.query("INSERT INTO products (org_id, name, category_id, list_price) VALUES ($1, 'Beta Secret Gadget', $2, 99)", [B, category!.category_id]);
});

describe("listFormOptions", () => {
  it("offers a company its own customers and products, sorted, with prices as numbers", async () => {
    const a = await optionsFor(A);
    expect(a.customers).toHaveLength(12);
    expect(a.customers.map((c) => c.name)).toEqual([...a.customers.map((c) => c.name)].sort());
    expect(a.products.length).toBeGreaterThan(5);
    expect(typeof a.products[0]!.list_price).toBe("number");
  });

  it("never offers company A a customer or product that only company B has", async () => {
    const a = await optionsFor(A);
    expect(a.customers.map((c) => c.name)).not.toContain("Beta Secret Traders");
    expect(a.products.map((p) => p.name)).not.toContain("Beta Secret Gadget");
    const b = await optionsFor(B);
    expect(b.customers.map((c) => c.name)).toContain("Beta Secret Traders");
    expect(b.products.map((p) => p.name)).toContain("Beta Secret Gadget");
  });

  it("offers nothing without a company set", async () => {
    await beginAsConnector(db, null, "read");
    try {
      const none = await listFormOptions(db, A);
      expect(none).toEqual({ customers: [], products: [] });
    } finally {
      await db.exec("ROLLBACK");
    }
  });
});
