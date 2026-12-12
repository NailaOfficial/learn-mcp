# Step 05 notes: Relational databases and normal forms with Neon

**Live MCP URL:** https://learn-mcp-step-05.naila-mcp.workers.dev/mcp

> Status (2026-11-29): deployed (version 5f928a08), migrations applied on Neon branch `step-05`, demo data seeded into my company, tested in claude.ai and ChatGPT (both CIMD). Evidence: VERIFICATION.md and the screenshots in this folder.

Stockroom's customers want to ask about their sales, and their history arrives as a messy spreadsheet. In this step the server gets a real business database (Neon Postgres). Migrations load the spreadsheet as it is, then take it through first, second and third normal form. Three read-only tools let Claude and ChatGPT explain the design, answer sales questions and show why normalization matters. Sign-in stays exactly as in step 04 (Better Auth on D1). The KV notes tools, their resources and the prompt are gone; sales data replaces them, and the token scope is now `sales`.

## What is where

| Part | File |
| --- | --- |
| The spreadsheet, as it arrived | `db/migrations/0001_flat_sales.sql` (written once by `scripts/generate-flat-sales.ts`, fixed seed) |
| 1NF, 2NF, 3NF | `db/migrations/0002_first_normal_form.sql`, `0003_second_normal_form.sql`, `0004_third_normal_form.sql` |
| Migration runner | `scripts/db.ts` (`applyMigrations`), run by `npm run db:migrate` |
| Seed (copy the demo data into my company) | `scripts/db.ts` (`copyDemoData`), run by `npm run db:seed -- <email>` |
| Neon from the Worker | `src/db.ts` (HTTP driver, every call in a READ ONLY transaction) |
| The fixed SQL behind the tools | `src/sales.ts` |
| The tools | `src/server.ts` |
| Tests | `test/db/` (migrations and SQL on PGlite), `test/worker/` (the whole server in workerd, real OAuth flow, PGlite behind a service binding) |

## Tables, rows and keys (with what we created)

- A **table** holds one kind of thing: `customers` holds customers, `orders` holds orders. A **row** is one of them: one customer, one order. A **column** is one fact about it: the customer's `city`.
- A **primary key** says which row is which. In `orders` it is `(org_id, order_id)`: the company, then the order's number inside that company. Two rows can never have the same key.
- A **foreign key** is a column that points at a row of another table. `orders.customer_id` points at a customer. Together with `org_id` it is `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`, so the database refuses an order whose customer doesn't exist, or belongs to another company.
- **One-to-many:** one customer has many orders (`orders.customer_id`). One category has many products.
- **Many-to-many:** an order has many products and a product is in many orders. `order_items` sits in between: one row per product per order, with its quantity and price.

## The flat spreadsheet and its anomalies

`staging.flat_sales` is one row per order line, December 2025 to November 2026: 203 orders, 473 rows, for a demo distributor. The customer's name, email and city, and the product's category and tax rate, are typed again on every row. These queries show what goes wrong (all from the demo company):

**Update anomaly.** Mehran Stationers moved from Hyderabad to Karachi on 1 August 2026. The city was on 65 rows; only some were changed.

```sql
SELECT customer_city, count(*) AS rows, min(order_date), max(order_date)
FROM staging.flat_sales WHERE customer_email = 'sales@mehran.example'
GROUP BY customer_city;
-- Hyderabad  51 rows  2025-12-20 .. 2026-08-09   <- still Hyderabad after the move
-- Karachi    14 rows  2026-08-11 .. 2026-11-08
```

So "which city is Mehran in?" has two answers. The same happens to a fact that belongs to the category: Packaging's tax rate is 15% on 69 rows and 17% on one row (a typo), because it is typed on every sale.

**Insert anomaly.** Stockroom's client wants to add a new product, "Bubble wrap roll 50m", before anyone buys it. A spreadsheet row needs an order number, a date and a customer, so there is nowhere to put it without making up an order.

```sql
-- Impossible without inventing an order: order_no, order_date and customer_* are required
INSERT INTO staging.flat_sales (org_id, row_no, product, category, ...) VALUES (...);
```

**Delete anomaly.** Saddar Wholesale ordered once. Deleting that order's row deletes everything we know about the customer.

```sql
SELECT customer_name, count(DISTINCT order_no) AS orders
FROM staging.flat_sales GROUP BY customer_name HAVING count(DISTINCT order_no) = 1;
-- Saddar Wholesale  1
```

**Several values in one cell.** Six rows typed two products into one row (`'Ballpoint pens (box of 50); USB-C cable 1m'`, price `'900; 450'`, quantity `'6; 8'`). A plain sum over the sheet only works on the other rows: it gives 4,781,800 PKR, while the real total is 4,869,800 PKR.

## Normalizing, one form at a time

### First normal form (1NF), migration 0002

- **Rule:** each cell holds one value; no repeating groups.
- **Broken by:** `product`, `category`, `category_tax_rate`, `unit_price` and `quantity` on the six rows that hold `"A; B"`. Because of them those columns had to be text.
- **Fix:** `staging.sales_1nf` splits each such cell into one row per product (`unnest` over the five arrays side by side) and gives every column its real type (`numeric`, `integer`). 473 rows become 479. Key: `(org_id, order_no, product_name)`.

### Second normal form (2NF), migration 0003

- **Rule:** with a composite key, every other column depends on the whole key, not part of it.
- **Broken by:** in `sales_1nf` the key is `(org_id, order_no, product_name)`, but
  - `order_date`, `customer_name`, `customer_email`, `customer_city` depend on `order_no` alone;
  - `category_name`, `category_tax_rate` depend on `product_name` alone.
  Only `quantity` and `unit_price` need the whole key.
- **Fix:** three tables, one per key: `staging.orders_2nf` (one row per order), `staging.products_2nf` (one row per product), `staging.order_lines_2nf` (one row per product per order). A product can only have one tax rate now, so the mistyped 17 is dropped in favour of the value most rows agree on (`mode()`); `compare_designs` still reports it.

### Third normal form (3NF), migration 0004

- **Rule:** no column depends on another non-key column; each fact is stored once, in the table it describes.
- **Broken by:**
  - `orders_2nf`: `customer_name` and `customer_city` depend on `customer_email` (the customer), not on the order. This is exactly why the sheet gave Mehran two cities.
  - `products_2nf`: `category_tax_rate` depends on `category_name`, not on the product.
- **Fix:** `customers` and `categories` get their own tables; `orders` and `products` point at them. The final tables are `customers`, `categories`, `products`, `orders` and `order_items`. A customer's city comes from their newest order (Karachi for Mehran).
- **Constraints:** `NOT NULL` on every column; `CHECK` that quantity is above 0, prices are not negative, the tax rate is 0 to 100, the email has an `@`, and the company is not empty; `UNIQUE (org_id, email)` for customers and `UNIQUE (org_id, name)` for products and categories.

### The copy we keep on purpose

`order_items.unit_price` repeats a price, which strict 3NF would keep only in `products`. We keep it deliberately: A4 paper was sold at 1,450 PKR until June and 1,600 PKR from July. If old sales read the price from `products`, every past invoice would change when the catalog price does. `products.list_price` is today's price; `order_items.unit_price` is the price that was charged.

### The company in every key

Every table has `org_id` (the company from step 04, from the verified token), every primary key starts with it, and every foreign key includes it (book lesson 19.7). So an order line in one company can never point at another company's order or product, even through a bug: the database refuses it (tested in `test/db/migrations.test.ts`). The sample data belongs to a `demo` company; `npm run db:seed` copies it into my own company, keeping the same IDs, which only works because the company is part of every key. Step 06 adds row-level security on top.

## ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "unique per company"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "unique per company"
        numeric tax_rate_pct
    }
    products {
        text org_id PK
        int product_id PK
        text name "unique per company"
        int category_id FK
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        int order_id PK
        text order_no "unique per company"
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        int order_id PK, FK
        int product_id PK, FK
        int quantity
        numeric unit_price "price when sold (copy on purpose)"
    }
```

## The tools

| Tool | What it does | Safety |
| --- | --- | --- |
| `describe_schema` | Tables, columns, types, keys, constraints and my company's row counts, read from Postgres's own catalog | read-only |
| `answer_business_question` | One of ten named questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `repeat_customers`, `products_never_sold`, `largest_orders`, `sales_tax_by_category`; optional `from`/`to` dates and a `limit` | fixed SQL, values as `$` parameters |
| `compare_designs` | Runs one check on the spreadsheet and on the normalized tables: `customer_cities`, `category_tax_rates`, `total_revenue`, `product_prices`, `one_order_customers`, and explains the difference | read-only |
| `list_company_members` | From step 04, admins only | 403 for members |

Why no "run SQL" tool: the model never writes SQL. It picks a question by name; the only values it can pass are checked dates and a number from 1 to 50, and they travel as parameters, never inside the SQL text. Every query filters by my company (`$1`), which comes from the token, not from the model. On top of that, every call runs in a `READ ONLY` transaction, so even a buggy query can't change data. All tools have `readOnlyHint: true`.

## Design decisions

- **Driver:** `@neondatabase/serverless` over HTTP in the Worker. Each tool call is one HTTPS request to Neon, with no connection to keep open, which fits a Worker. The scripts use the same package's `Pool` (a normal Postgres connection over WebSocket), because a migration needs several statements in one transaction. Step 06 moves the Worker to Hyperdrive.
- **Migration runner:** our own, about 50 lines (`scripts/db.ts`): numbered files, applied in order, each in a transaction, recorded with a checksum in `schema_migrations`. If an applied file is edited, it stops. A failed migration keeps nothing. No extra dependency.
- **Neon branches:** `production` is the project's root. `step-05` is this step's branch, so later steps get their own branch and never break this one while it is graded. The free plan allows 10 branches per project; steps 05 to 20 need more, so older step branches will need a plan later.
- **Its own auth database:** step 05 uses a new D1 (`learn-mcp-auth-05`) with its own `BETTER_AUTH_SECRET`. Better Auth encrypts its signing keys in D1 with that secret, and step 04's production secret was generated straight into Cloudflare and never saved, so sharing step 04's database was not possible without changing step 04 while it is graded. The cost: I sign up once more here (as `naila-step05@example.com`).
- **Tests without Neon:** PGlite (real Postgres in WebAssembly) runs the real migrations in memory. The Worker tests reach it through a `TEST_PG` service binding that only `vitest.config.ts` defines; `src/db.ts` uses it if present, otherwise Neon.

## Prompts to try

In Claude and ChatGPT, with only the Step 05 connector on:

1. "Explain how my sales database is designed: the tables, their keys and how they connect."
2. "Who were my top 5 customers this year?"
3. "What was my revenue each month?"
4. "Which product sold the most in November 2026?"
5. "Why did the old spreadsheet give Mehran Stationers two different cities?"

## Commands

```powershell
npm install
npm run typecheck
npm test                                     # 67 tests: database (PGlite) and Worker (workerd)
npm run db:migrate                           # applies db/migrations to DATABASE_URL (.dev.vars)
npm run db:seed -- naila-step05@example.com  # copies the demo sales into my company (after the first sign-in)
npm run deploy
```

## Defence notes (for the video at step 08, not this step)

Questions to be ready for: Why is `org_id` in every key? Why is `unit_price` on `order_items` if 3NF says to store a fact once? Why can't the model send SQL? What happens if a migration fails halfway?

## Reflection

- **What I learned:** Is step mein samajh aaya ke customers, products aur orders ka data database ki alag tables mein hota hai aur keys se aapas mein jurta hai. Maine sales database ka design aur top customers ka result poochh kar dekha.
- **What was hard and how I got past it:** Neon ki connection string .dev.vars mein lagate waqt uljhan hui. Claude ki rehnumai mein configuration ki aur string ko chat ya Git mein share kiye baghair setup complete kiya.
- **What I will learn next on my own:** Main SQL joins khud seekhna chahti hoon, taake samajh sakoon ke customers aur orders ki tables mila kar top customers ka jawab kaise nikalta hai.
