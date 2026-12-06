import type { Row, Tx } from "./db";

/** One SQL statement with $1, $2... placeholders and its values. */
export type Query = { text: string; params: unknown[] };

/** Runs fixed queries one after another inside the tool's transaction. */
async function run(tx: Tx, queries: Query[]): Promise<Row[][]> {
  const out: Row[][] = [];
  for (const q of queries) out.push(await tx.query(q.text, q.params));
  return out;
}

/**
 * The fixed SQL behind the sales tools. The model never writes SQL: it picks
 * a question by name, and the values it may pass (dates, a row limit) go in
 * as $parameters, never into the SQL text. Every query is filtered by the
 * caller's company ($1), which comes from the verified token, and row-level
 * security filters it again inside the database (two locks, not one).
 *
 * Money is numeric in Postgres (exact). Totals are rounded to 2 decimals and
 * sent as JSON numbers; at these sizes that is exact to the paisa.
 */

export type Filters = { from: string | null; to: string | null; limit: number };

// The sales in range for one company, one row per order line. $1 company, $2 from, $3 to.
export const SALES = `
WITH sales AS (
  SELECT o.org_id, o.order_id, o.order_no, o.order_date, o.customer_id,
         i.product_id, i.quantity, i.unit_price, i.quantity * i.unit_price AS amount
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
)`;

type Question = {
  title: string;
  /** Shown to the model in the tool description. */
  about: string;
  columns: string[];
  /** Uses $4 as a row limit. */
  limited: boolean;
  sql: string;
};

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    about: "orders and revenue for each month",
    columns: ["month", "orders", "revenue"],
    limited: false,
    sql: `${SALES}
SELECT to_char(order_date, 'YYYY-MM') AS month,
       count(DISTINCT order_id)::int AS orders,
       round(sum(amount), 2)::float8 AS revenue
FROM sales GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    title: "Top products by revenue",
    about: "best-selling products by revenue, with units sold",
    columns: ["product", "category", "units", "revenue"],
    limited: true,
    sql: `${SALES}
SELECT p.name AS product, c.name AS category,
       sum(s.quantity)::int AS units, round(sum(s.amount), 2)::float8 AS revenue
FROM sales AS s
JOIN products AS p ON p.org_id = s.org_id AND p.product_id = s.product_id
JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  best_customers: {
    title: "Best customers by revenue",
    about: "customers who bought the most, with their city and number of orders",
    columns: ["customer", "city", "orders", "revenue"],
    limited: true,
    sql: `${SALES}
SELECT cu.name AS customer, cu.city,
       count(DISTINCT s.order_id)::int AS orders, round(sum(s.amount), 2)::float8 AS revenue
FROM sales AS s
JOIN customers AS cu ON cu.org_id = s.org_id AND cu.customer_id = s.customer_id
GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    about: "units and revenue per product category, with each category's share",
    columns: ["category", "units", "revenue", "share_pct"],
    limited: false,
    sql: `${SALES}
SELECT c.name AS category, sum(s.quantity)::int AS units,
       round(sum(s.amount), 2)::float8 AS revenue,
       round(100 * sum(s.amount) / sum(sum(s.amount)) OVER (), 1)::float8 AS share_pct
FROM sales AS s
JOIN products AS p ON p.org_id = s.org_id AND p.product_id = s.product_id
JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
GROUP BY c.name ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    about: "revenue per city where customers are based (their current city)",
    columns: ["city", "customers", "orders", "revenue"],
    limited: false,
    sql: `${SALES}
SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
       count(DISTINCT s.order_id)::int AS orders, round(sum(s.amount), 2)::float8 AS revenue
FROM sales AS s
JOIN customers AS cu ON cu.org_id = s.org_id AND cu.customer_id = s.customer_id
GROUP BY cu.city ORDER BY revenue DESC`,
  },
  average_order_value: {
    title: "Average order value",
    about: "number of orders, total revenue and the average order value",
    columns: ["orders", "revenue", "average_order_value"],
    limited: false,
    sql: `${SALES}
SELECT count(DISTINCT order_id)::int AS orders,
       round(coalesce(sum(amount), 0), 2)::float8 AS revenue,
       round(coalesce(sum(amount) / nullif(count(DISTINCT order_id), 0), 0), 2)::float8 AS average_order_value
FROM sales`,
  },
  repeat_customers: {
    title: "Repeat customers",
    about: "customers with two or more orders, their first and last order dates",
    columns: ["customer", "city", "orders", "first_order", "last_order", "revenue"],
    limited: true,
    sql: `${SALES}
SELECT cu.name AS customer, cu.city, count(DISTINCT s.order_id)::int AS orders,
       to_char(min(s.order_date), 'YYYY-MM-DD') AS first_order,
       to_char(max(s.order_date), 'YYYY-MM-DD') AS last_order,
       round(sum(s.amount), 2)::float8 AS revenue
FROM sales AS s
JOIN customers AS cu ON cu.org_id = s.org_id AND cu.customer_id = s.customer_id
GROUP BY cu.name, cu.city HAVING count(DISTINCT s.order_id) >= 2
ORDER BY orders DESC, customer LIMIT $4`,
  },
  products_never_sold: {
    title: "Products with no sales",
    about: "catalog products nobody bought in the period, with their list price",
    columns: ["product", "category", "list_price"],
    limited: false,
    sql: `${SALES}
SELECT p.name AS product, c.name AS category, p.list_price::float8 AS list_price
FROM products AS p
JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
WHERE p.org_id = $1
  AND NOT EXISTS (SELECT 1 FROM sales AS s WHERE s.product_id = p.product_id)
ORDER BY p.name`,
  },
  largest_orders: {
    title: "Largest orders",
    about: "the biggest single orders by value",
    columns: ["order_no", "order_date", "customer", "items", "total"],
    limited: true,
    sql: `${SALES}
SELECT s.order_no, to_char(s.order_date, 'YYYY-MM-DD') AS order_date, cu.name AS customer,
       count(*)::int AS items, round(sum(s.amount), 2)::float8 AS total
FROM sales AS s
JOIN customers AS cu ON cu.org_id = s.org_id AND cu.customer_id = s.customer_id
GROUP BY s.order_no, s.order_date, cu.name ORDER BY total DESC, s.order_no LIMIT $4`,
  },
  sales_tax_by_category: {
    title: "Sales tax by category",
    about: "revenue and the sales tax due on it per category, using each category's tax rate",
    columns: ["category", "tax_rate_pct", "revenue", "sales_tax"],
    limited: false,
    sql: `${SALES}
SELECT c.name AS category, c.tax_rate_pct::float8 AS tax_rate_pct,
       round(sum(s.amount), 2)::float8 AS revenue,
       round(sum(s.amount) * c.tax_rate_pct / 100, 2)::float8 AS sales_tax
FROM sales AS s
JOIN products AS p ON p.org_id = s.org_id AND p.product_id = s.product_id
JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
GROUP BY c.name, c.tax_rate_pct ORDER BY revenue DESC`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export function questionQuery(name: QuestionName, orgId: string, f: Filters): Query {
  const q: Question = QUESTIONS[name];
  const params: unknown[] = [orgId, f.from, f.to];
  if (q.limited) params.push(f.limit);
  return { text: q.sql, params };
}

export async function answerQuestion(tx: Tx, name: QuestionName, orgId: string, f: Filters) {
  const [rows] = await run(tx, [questionQuery(name, orgId, f)]);
  return { question: name, title: QUESTIONS[name].title, columns: QUESTIONS[name].columns, rows: rows ?? [] };
}

// ---------------------------------------------------------------- the schema

export const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

export type TableInfo = {
  name: string;
  description: string;
  rowsInYourCompany: number;
  columns: { name: string; type: string; nullable: boolean; description: string | null }[];
  primaryKey: string;
  foreignKeys: string[];
  unique: string[];
  checks: string[];
};

/** Reads the design from Postgres's own catalog, so it is always the real one. */
export async function describeSchema(tx: Tx, orgId: string): Promise<TableInfo[]> {
  const [tables = [], columns = [], constraints = [], counts = []] = await run(tx, [
    {
      text: `SELECT c.relname AS name, obj_description(c.oid, 'pg_class') AS description
             FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
      params: [TABLES],
    },
    {
      text: `SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
                    NOT a.attnotnull AS nullable, col_description(c.oid, a.attnum) AS description
             FROM pg_attribute AS a
             JOIN pg_class AS c ON c.oid = a.attrelid
             JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY c.relname, a.attnum`,
      params: [TABLES],
    },
    {
      text: `SELECT c.relname AS table, k.contype AS kind, pg_get_constraintdef(k.oid) AS definition
             FROM pg_constraint AS k
             JOIN pg_class AS c ON c.oid = k.conrelid
             JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
             ORDER BY c.relname, k.conname`,
      params: [TABLES],
    },
    {
      text: `SELECT 'customers' AS name, count(*)::int AS n FROM customers WHERE org_id = $1
             UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
             UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
             UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
             UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`,
      params: [orgId],
    },
  ]);

  return TABLES.filter((t) => tables.some((r) => r.name === t)).map((t) => {
    const of = (kind: string) =>
      constraints.filter((k) => k.table === t && k.kind === kind).map((k) => String(k.definition));
    return {
      name: t,
      description: String(tables.find((r) => r.name === t)?.description ?? ""),
      rowsInYourCompany: Number(counts.find((r) => r.name === t)?.n ?? 0),
      columns: columns
        .filter((c) => c.table === t)
        .map((c) => ({
          name: String(c.name),
          type: String(c.type),
          nullable: Boolean(c.nullable),
          description: (c.description as string | null) ?? null,
        })),
      primaryKey: of("p")[0] ?? "",
      foreignKeys: of("f"),
      unique: of("u"),
      checks: of("c"),
    };
  });
}

// ------------------------------------------------- flat sheet vs normalized

export const TOPICS = {
  customer_cities: "Does each customer have one city? (update anomaly)",
  category_tax_rates: "Does each category have one tax rate? (the same fact stored many times)",
  total_revenue: "What is total revenue? (cells with several values)",
  product_prices: "Why does a product have more than one price? (a copy kept on purpose)",
  one_order_customers: "What is lost if an order is deleted? (delete anomaly)",
} as const;
export type Topic = keyof typeof TOPICS;
export const TOPIC_NAMES = Object.keys(TOPICS) as [Topic, ...Topic[]];

// Splits the cells that hold several products ("A; B") into one row each, side by side.
const FLAT_LINES = `
SELECT f.org_id, f.row_no, f.order_no, f.order_date, f.customer_email, trim(x.product) AS product,
       trim(x.category) AS category, trim(x.tax) AS tax, trim(x.price) AS price
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(string_to_array(f.product, ';'), string_to_array(f.category, ';'),
                          string_to_array(f.category_tax_rate, ';'), string_to_array(f.unit_price, ';'))
  AS x(product, category, tax, price)
WHERE f.org_id = $1`;

const COMPARE: Record<Topic, { flat: string; normalized: string }> = {
  customer_cities: {
    flat: `SELECT customer_name AS customer, customer_city AS city, count(*)::int AS rows,
                  to_char(min(order_date), 'YYYY-MM-DD') AS first_seen, to_char(max(order_date), 'YYYY-MM-DD') AS last_seen
           FROM staging.flat_sales
           WHERE org_id = $1 AND customer_email IN (
             SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
             GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
           GROUP BY customer_name, customer_city ORDER BY customer, first_seen`,
    normalized: `SELECT name AS customer, city FROM customers
                 WHERE org_id = $1 AND email IN (
                   SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
                   GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
                 ORDER BY name`,
  },
  category_tax_rates: {
    flat: `SELECT category, tax AS tax_rate_pct, count(*)::int AS rows FROM (${FLAT_LINES}) AS l
           GROUP BY category, tax ORDER BY category, rows DESC`,
    normalized: `SELECT name AS category, tax_rate_pct::float8 AS tax_rate_pct FROM categories WHERE org_id = $1 ORDER BY name`,
  },
  total_revenue: {
    // The naive sum a spreadsheet formula would do: it can only use rows whose
    // quantity and price are plain numbers.
    flat: `SELECT count(*)::int AS rows,
                  count(*) FILTER (WHERE quantity !~ '^[0-9]+$')::int AS rows_with_several_products,
                  round(coalesce(sum(quantity::int * unit_price::numeric) FILTER (WHERE quantity ~ '^[0-9]+$'), 0), 2)::float8 AS revenue_from_plain_rows
           FROM staging.flat_sales WHERE org_id = $1`,
    normalized: `SELECT count(*)::int AS order_lines, round(coalesce(sum(quantity * unit_price), 0), 2)::float8 AS revenue
                 FROM order_items WHERE org_id = $1`,
  },
  product_prices: {
    flat: `SELECT product, price, count(*)::int AS rows,
                  to_char(min(order_date), 'YYYY-MM-DD') AS first_sold, to_char(max(order_date), 'YYYY-MM-DD') AS last_sold
           FROM (${FLAT_LINES}) AS l
           WHERE product IN (SELECT product FROM (${FLAT_LINES}) AS m GROUP BY product HAVING count(DISTINCT price) > 1)
           GROUP BY product, price ORDER BY product, first_sold`,
    normalized: `SELECT p.name AS product, p.list_price::float8 AS list_price,
                        min(i.unit_price)::float8 AS lowest_price_sold, max(i.unit_price)::float8 AS highest_price_sold
                 FROM products AS p
                 JOIN order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
                 WHERE p.org_id = $1
                 GROUP BY p.name, p.list_price HAVING count(DISTINCT i.unit_price) > 1 ORDER BY p.name`,
  },
  one_order_customers: {
    flat: `SELECT customer_name AS customer, min(order_no) AS only_order, count(*)::int AS rows
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY customer_name HAVING count(DISTINCT order_no) = 1 ORDER BY customer`,
    normalized: `SELECT c.name AS customer, c.email, c.city, count(o.order_id)::int AS orders
                 FROM customers AS c
                 LEFT JOIN orders AS o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
                 WHERE c.org_id = $1
                 GROUP BY c.name, c.email, c.city HAVING count(o.order_id) <= 1 ORDER BY c.name`,
  },
};

/** What the difference means, in plain words, built from the rows. */
function findings(topic: Topic, flat: Row[], normalized: Row[]): string[] {
  switch (topic) {
    case "customer_cities": {
      const names = [...new Set(flat.map((r) => String(r.customer)))];
      if (names.length === 0) return ["Every customer has one city in the spreadsheet too."];
      return names.map((n) => {
        const cities = flat.filter((r) => r.customer === n).map((r) => `${r.city} (${r.rows} rows, ${r.first_seen} to ${r.last_seen})`);
        const now = normalized.find((r) => r.customer === n)?.city;
        return `${n} has ${cities.length} cities in the spreadsheet: ${cities.join("; ")}. The city was typed on every row, so when the customer moved, some rows were updated and others were not (an update anomaly). The customers table stores the city once: ${now}.`;
      });
    }
    case "category_tax_rates": {
      const out: string[] = [];
      for (const cat of new Set(flat.map((r) => String(r.category)))) {
        const rates = flat.filter((r) => r.category === cat);
        if (rates.length > 1) {
          const kept = normalized.find((r) => r.category === cat)?.tax_rate_pct;
          out.push(
            `${cat} has ${rates.length} different tax rates in the spreadsheet: ${rates.map((r) => `${r.tax_rate_pct}% on ${r.rows} rows`).join(", ")}. The rate depends on the category, but was typed on every sale, so one typo makes the data disagree with itself. The categories table stores it once: ${kept}%.`,
          );
        }
      }
      return out.length ? out : ["Every category has one tax rate in the spreadsheet."];
    }
    case "total_revenue": {
      const f = flat[0] ?? {};
      const n = normalized[0] ?? {};
      const missing = Number(n.revenue ?? 0) - Number(f.revenue_from_plain_rows ?? 0);
      return [
        `A simple sum over the spreadsheet gives ${f.revenue_from_plain_rows} PKR, because ${f.rows_with_several_products} rows hold several products in one cell and can't be added up. The normalized tables give ${n.revenue} PKR: ${missing.toFixed(2)} PKR more, from those rows. One value per cell (1NF) is what makes the total right.`,
      ];
    }
    case "product_prices":
      return normalized.length === 0
        ? ["No product was sold at more than one price."]
        : normalized.map(
            (r) =>
              `${r.product} was sold at ${r.lowest_price_sold} and ${r.highest_price_sold} PKR; today's list price is ${r.list_price}. This is not an error: order_items keeps the price of each sale on purpose (a deliberate break from 3NF), so old sales don't change when the catalog price does.`,
          );
    case "one_order_customers":
      return flat.length === 0
        ? ["Every customer has more than one order."]
        : flat.map(
            (r) =>
              `${r.customer} appears only on order ${r.only_order}. In the spreadsheet, deleting that order's rows would delete everything we know about this customer (a delete anomaly). In the normalized design the customer stays in the customers table.`,
          );
  }
}

export async function compareDesigns(tx: Tx, topic: Topic, orgId: string) {
  const q = COMPARE[topic];
  const [flat = [], normalized = []] = await run(tx, [
    { text: q.flat, params: [orgId] },
    { text: q.normalized, params: [orgId] },
  ]);
  return { topic, question: TOPICS[topic], flat, normalized, findings: findings(topic, flat, normalized) };
}
