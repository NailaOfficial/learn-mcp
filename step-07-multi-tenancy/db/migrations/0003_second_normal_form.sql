-- 0003: second normal form (2NF).
--
-- Rule: in a table with a composite key, every other column depends on the
-- whole key, not on part of it.
-- Broken by: staging.sales_1nf, key (org_id, order_no, product_name).
--   - order_date, customer_name, customer_email and customer_city depend on
--     order_no alone (the order), not on which product was bought;
--   - category_name and category_tax_rate depend on product_name alone.
--   Only quantity and unit_price need the whole key: how many of this product,
--   at what price, in this order.
--
-- Fix: three tables, one per key: orders (order_no), products (product_name)
-- and order lines (order_no + product_name).
--
-- Data cleaning on the way: the spreadsheet typed the tax rate on every row,
-- and one row disagrees (17 instead of 15). A product can only have one value
-- now, so we keep the value most of its rows agree on (mode()), and
-- compare_designs reports the outlier.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id            text          NOT NULL,
  product_name      text          NOT NULL,
  category_name     text          NOT NULL,
  category_tax_rate numeric(5, 2) NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text           NOT NULL,
  order_no     text           NOT NULL,
  product_name text           NOT NULL,
  quantity     integer        NOT NULL,
  unit_price   numeric(12, 2) NOT NULL,
  PRIMARY KEY (org_id, order_no, product_name),
  FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf (org_id, order_no),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

COMMENT ON TABLE staging.orders_2nf IS 'Step 2 of normalization (2NF): one row per order. Still repeats the customer''s name and city on every order.';
COMMENT ON TABLE staging.products_2nf IS 'Step 2 of normalization (2NF): one row per product. Still repeats the category''s tax rate on every product.';
COMMENT ON TABLE staging.order_lines_2nf IS 'Step 2 of normalization (2NF): one row per product per order.';

-- Every line of one order carries the same order details, so any one line will do.
INSERT INTO staging.orders_2nf
SELECT DISTINCT ON (org_id, order_no)
       org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_no;

INSERT INTO staging.products_2nf
SELECT org_id, product_name,
       mode() WITHIN GROUP (ORDER BY category_name),
       mode() WITHIN GROUP (ORDER BY category_tax_rate)
FROM staging.sales_1nf
GROUP BY org_id, product_name;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_no, product_name, quantity, unit_price
FROM staging.sales_1nf;
