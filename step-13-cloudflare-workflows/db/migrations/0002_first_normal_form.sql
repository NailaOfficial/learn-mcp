-- 0002: first normal form (1NF).
--
-- Rule: every cell holds one value, and there are no repeating groups.
-- Broken by: six rows of staging.flat_sales that typed two products into one
-- row ("A; B" in product, category, category_tax_rate, unit_price and
-- quantity). Because of them, unit_price and quantity can't even be numbers.
--
-- Fix: split each of those cells into one row per product, and give every
-- column its real type. unnest() with several arrays walks them side by side,
-- so the first product keeps the first price and the first quantity.
-- The key of the 1NF table is (org_id, order_no, product_name): one row per
-- product per order.

CREATE TABLE staging.sales_1nf (
  org_id            text          NOT NULL,
  order_no          text          NOT NULL,
  order_date        date          NOT NULL,
  customer_name     text          NOT NULL,
  customer_email    text          NOT NULL,
  customer_city     text          NOT NULL,
  product_name      text          NOT NULL,
  category_name     text          NOT NULL,
  category_tax_rate numeric(5, 2) NOT NULL,
  unit_price        numeric(12, 2) NOT NULL,
  quantity          integer       NOT NULL,
  PRIMARY KEY (org_id, order_no, product_name)
);

COMMENT ON TABLE staging.sales_1nf IS
  'Step 1 of normalization (1NF): one value per cell. Still repeats customer and product details on every row.';

INSERT INTO staging.sales_1nf
SELECT f.org_id, f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(cell.product), trim(cell.category),
       trim(cell.tax)::numeric, trim(cell.price)::numeric, trim(cell.qty)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product, ';'),
  string_to_array(f.category, ';'),
  string_to_array(f.category_tax_rate, ';'),
  string_to_array(f.unit_price, ';'),
  string_to_array(f.quantity, ';')
) AS cell(product, category, tax, price, qty);
