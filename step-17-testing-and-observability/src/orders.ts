import type { Row, Tx } from "./db";
import { recordOrderEvents, type Cause } from "./events";
import { SALES } from "./sales";

/**
 * The step 06 tools' SQL: paging through orders, summaries, and creating an
 * order. Every function runs inside forTenant (src/db.ts), so row-level
 * security already limits each table to the caller's company; the explicit
 * org_id = $1 filters stay as a second lock.
 */

/** A problem the user can fix (bad name, duplicate product...). It rolls the transaction back. */
export class InputProblem extends Error {}

// ------------------------------------------------------------------ cursor

/**
 * The cursor is the last order shown: its date and ID, in base64. The next
 * page starts strictly after it (keyset pagination), so new orders never make
 * a page skip or repeat a row, and no page reads past what it returns.
 */
export function encodeCursor(orderDate: string, orderId: number): string {
  return btoa(JSON.stringify([orderDate, orderId])).replace(/=+$/, "");
}

export function decodeCursor(cursor: string): { date: string; id: number } {
  try {
    const [date, id] = JSON.parse(atob(cursor)) as [unknown, unknown];
    if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isInteger(id) && (id as number) > 0) {
      return { date, id: id as number };
    }
  } catch {
    // fall through
  }
  throw new InputProblem("That cursor isn't valid. Pass back the nextCursor from the previous page, or leave it out to start again.");
}

/** Escapes % and _ so a search for "50%" is literal, then wraps it for ILIKE. */
function contains(text: string | undefined): string | null {
  return text ? `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
}

// ------------------------------------------------------------- list_orders

export type OrderFilters = {
  from: string | null;
  to: string | null;
  customer?: string;
  product?: string;
  limit: number;
  cursor?: string;
};

// $1 company, $2 from, $3 to, $4 customer pattern, $5 product pattern
const ORDER_FILTERS = `
  o.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date <= $3::date)
  AND ($4::text IS NULL OR c.name ILIKE $4 OR c.email ILIKE $4)
  AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items AS i2
        JOIN products AS p ON p.org_id = i2.org_id AND p.product_id = i2.product_id
        WHERE i2.org_id = o.org_id AND i2.order_id = o.order_id AND p.name ILIKE $5))`;

export async function listOrders(tx: Tx, orgId: string, f: OrderFilters) {
  const after = f.cursor ? decodeCursor(f.cursor) : null;
  const base = [orgId, f.from, f.to, contains(f.customer), contains(f.product)];

  const rows = await tx.query<{ order_id: number; order_no: string; order_date: string; customer: string; city: string; items: number; total: number }>(
    `SELECT o.order_id, o.order_no, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer, c.city,
            count(i.product_id)::int AS items, round(sum(i.quantity * i.unit_price), 2)::float8 AS total
     FROM orders AS o
     JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE ${ORDER_FILTERS}
       AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
     GROUP BY o.order_id, o.order_no, o.order_date, c.name, c.city
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $8`,
    [...base, after?.date ?? null, after?.id ?? null, f.limit + 1],
  );
  const [all] = await tx.query<{ orders: number; total: number }>(
    `SELECT count(*)::int AS orders, round(coalesce(sum(t.total), 0), 2)::float8 AS total
     FROM (SELECT sum(i.quantity * i.unit_price) AS total
           FROM orders AS o
           JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
           JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
           WHERE ${ORDER_FILTERS}
           GROUP BY o.order_id) AS t`,
    base,
  );

  const page = rows.slice(0, f.limit);
  const last = page.at(-1);
  return {
    orders: page.map(({ order_id: _id, ...o }) => o),
    matching: { orders: all?.orders ?? 0, total: all?.total ?? 0 },
    nextCursor: rows.length > f.limit && last ? encodeCursor(last.order_date, last.order_id) : null,
  };
}

// -------------------------------------------------------- get_sales_summary

export const GROUPS = ["month", "product", "customer"] as const;
export type Group = (typeof GROUPS)[number];

const GROUP_SQL: Record<Group, { columns: string[]; sql: string }> = {
  month: {
    columns: ["month", "orders", "revenue"],
    sql: `SELECT to_char(order_date, 'YYYY-MM') AS month, count(DISTINCT order_id)::int AS orders,
                 round(sum(amount), 2)::float8 AS revenue
          FROM sales GROUP BY 1 ORDER BY 1`,
  },
  product: {
    columns: ["product", "category", "units", "orders", "revenue"],
    sql: `SELECT p.name AS product, c.name AS category, sum(s.quantity)::int AS units,
                 count(DISTINCT s.order_id)::int AS orders, round(sum(s.amount), 2)::float8 AS revenue
          FROM sales AS s
          JOIN products AS p ON p.org_id = s.org_id AND p.product_id = s.product_id
          JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
          GROUP BY p.name, c.name ORDER BY revenue DESC, product`,
  },
  customer: {
    columns: ["customer", "city", "orders", "revenue"],
    sql: `SELECT cu.name AS customer, cu.city, count(DISTINCT s.order_id)::int AS orders,
                 round(sum(s.amount), 2)::float8 AS revenue
          FROM sales AS s
          JOIN customers AS cu ON cu.org_id = s.org_id AND cu.customer_id = s.customer_id
          GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer`,
  },
};

export async function salesSummary(tx: Tx, orgId: string, by: Group, f: { from: string | null; to: string | null; limit: number }) {
  const params = [orgId, f.from, f.to];
  const [totals] = await tx.query<{ orders: number; revenue: number; average_order_value: number }>(
    `${SALES}
     SELECT count(DISTINCT order_id)::int AS orders, round(coalesce(sum(amount), 0), 2)::float8 AS revenue,
            round(coalesce(sum(amount) / nullif(count(DISTINCT order_id), 0), 0), 2)::float8 AS average_order_value
     FROM sales`,
    params,
  );
  const all = await tx.query(`${SALES}\n${GROUP_SQL[by].sql}`, params);
  // Months are at most a year or two; products and customers are cut to the top N, with the rest counted.
  const rows = by === "month" ? all : all.slice(0, f.limit);
  return {
    by,
    columns: GROUP_SQL[by].columns,
    totals: totals ?? { orders: 0, revenue: 0, average_order_value: 0 },
    rows,
    moreGroups: all.length - rows.length,
  };
}

// ------------------------------------------------------------- create_order

export type NewOrder = {
  customer: string;
  items: { product: string; quantity: number }[];
  orderDate: string;
  /** A draft ID (step 11). The same ID always gives back the same order, never a second one. */
  requestRef?: string;
  /** Who and which request caused the order, carried onto its events (step 15). */
  by?: Cause;
};

async function suggestions(tx: Tx, table: "customers" | "products", orgId: string, text: string): Promise<string[]> {
  const word = text.trim().split(/\s+/)[0] ?? text;
  const rows = await tx.query<{ name: string }>(
    `SELECT name FROM ${table} WHERE org_id = $1 AND name ILIKE $2 ORDER BY name LIMIT 5`,
    [orgId, contains(word)],
  );
  return rows.map((r) => r.name);
}

const hint = (names: string[]) => (names.length ? ` Did you mean: ${names.join(", ")}?` : "");

/**
 * Creates one order and its items in the caller's transaction: all of it is
 * saved, or none of it. Each line copies the product's current list price into
 * order_items.unit_price, the copy kept on purpose in step 05, so the order
 * keeps its price if the catalog changes later.
 */
export async function createOrder(tx: Tx, orgId: string, input: NewOrder): Promise<CreatedOrder> {
  // One order at a time per company: it keeps order numbers unique, and it makes
  // the "has this draft already been submitted?" check below safe, because a
  // second submit waits here until the first one has committed.
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('orders:' || $1))", [orgId]);
  if (input.requestRef) {
    const [existing] = await tx.query<{ order_no: string }>(`SELECT order_no FROM orders WHERE org_id = $1 AND request_ref = $2`, [orgId, input.requestRef]);
    if (existing) return { ...(await getOrder(tx, orgId, existing.order_no)), alreadyCreated: true };
  }
  const customers = await tx.query<{ customer_id: number; name: string; city: string }>(
    `SELECT customer_id, name, city FROM customers
     WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2))`,
    [orgId, input.customer.trim()],
  );
  if (customers.length === 0) {
    // The same words whether the customer doesn't exist or belongs to another
    // company: row-level security means this transaction can't tell the difference.
    throw new InputProblem(`No customer called "${input.customer}" was found.${hint(await suggestions(tx, "customers", orgId, input.customer))}`);
  }
  const customer = customers[0]!;

  const lines: { product_id: number; name: string; quantity: number; unit_price: number }[] = [];
  for (const item of input.items) {
    const [p] = await tx.query<{ product_id: number; name: string; list_price: string }>(
      `SELECT product_id, name, list_price FROM products WHERE org_id = $1 AND lower(name) = lower($2)`,
      [orgId, item.product.trim()],
    );
    if (!p) {
      throw new InputProblem(`No product called "${item.product}" was found.${hint(await suggestions(tx, "products", orgId, item.product))}`);
    }
    if (lines.some((l) => l.product_id === p.product_id)) {
      throw new InputProblem(`"${p.name}" is listed twice. Put it once, with the total quantity.`);
    }
    lines.push({ product_id: p.product_id, name: p.name, quantity: item.quantity, unit_price: Number(p.list_price) });
  }

  const [next] = await tx.query<{ order_no: string }>(
    `SELECT 'SO-' || (coalesce(max(substring(order_no FROM '^SO-([0-9]+)$')::int), 1000) + 1) AS order_no
     FROM orders WHERE org_id = $1`,
    [orgId],
  );
  const [order] = await tx.query<{ order_id: number }>(
    `INSERT INTO orders (org_id, order_no, customer_id, order_date, request_ref) VALUES ($1, $2, $3, $4::date, $5) RETURNING order_id`,
    [orgId, next!.order_no, customer.customer_id, input.orderDate, input.requestRef ?? null],
  );
  for (const l of lines) {
    await tx.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)`,
      [orgId, order!.order_id, l.product_id, l.quantity, l.unit_price],
    );
  }

  const total = Math.round(lines.reduce((s, l) => s + l.quantity * l.unit_price, 0) * 100) / 100;
  // Step 15: the events go into the outbox in THIS transaction. If anything above or below throws, the order
  // and its events are rolled back together; if the commit happens, both are saved.
  await recordOrderEvents(tx, orgId, { orderNo: next!.order_no, orderDate: input.orderDate, total, customer: customer.name }, input.by ?? {});
  return {
    order_no: next!.order_no,
    order_date: input.orderDate,
    customer: customer.name,
    city: customer.city,
    items: lines.map((l) => ({ product: l.name, quantity: l.quantity, unit_price: l.unit_price, amount: l.quantity * l.unit_price })),
    total,
    alreadyCreated: false,
  };
}

export type CreatedOrder = {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  items: { product: string; quantity: number; unit_price: number; amount: number }[];
  total: number;
  /** true when a retried draft found its order already saved. */
  alreadyCreated: boolean;
};

export type { Row };

// ---------------------------------------------------------------- get_order

/**
 * One order by its number. Under row-level security another company's order
 * is simply not there, so "not found" reads the same whether the number
 * doesn't exist or belongs to someone else.
 */
export async function getOrder(tx: Tx, orgId: string, orderNo: string) {
  const [order] = await tx.query<{ order_id: number; order_no: string; order_date: string; customer: string; city: string }>(
    `SELECT o.order_id, o.order_no, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer, c.city
     FROM orders AS o JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     WHERE o.org_id = $1 AND upper(o.order_no) = upper($2)`,
    [orgId, orderNo.trim()],
  );
  if (!order) throw new InputProblem(`No order ${orderNo} was found in your company.`);
  const items = await tx.query<{ product: string; quantity: number; unit_price: number; amount: number }>(
    `SELECT p.name AS product, i.quantity, i.unit_price::float8 AS unit_price, (i.quantity * i.unit_price)::float8 AS amount
     FROM order_items AS i JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY p.name`,
    [orgId, order.order_id],
  );
  const { order_id: _id, ...head } = order;
  return { ...head, items, total: Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100 };
}

// ---------------------------------------------------------- open_order_form

/** The names the order form offers: this company's customers and products (row-level security keeps other companies out). */
export async function listFormOptions(tx: Tx, orgId: string) {
  const customers = await tx.query<{ name: string; city: string }>(
    "SELECT name, city FROM customers WHERE org_id = $1 ORDER BY name LIMIT 200",
    [orgId],
  );
  const products = await tx.query<{ name: string; list_price: number }>(
    "SELECT name, list_price::float8 AS list_price FROM products WHERE org_id = $1 ORDER BY name LIMIT 200",
    [orgId],
  );
  return { customers, products };
}
