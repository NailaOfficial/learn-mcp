-- 0005: a least-privilege role for the server, and forced row-level security.
--
-- Two roles (book lessons 19.8 to 19.10):
--   - the OWNER (neondb_owner on Neon) runs these migrations and owns the tables;
--   - mcp_connector is what the Worker logs in as, through Hyperdrive. It can
--     read and write business rows, but can't change the schema, can't TRUNCATE,
--     and has no BYPASSRLS, so the policies below always apply to it.
--
-- The role is created here WITHOUT a password and without LOGIN, so nothing
-- secret is in git. `npm run db:connector` gives it LOGIN and a random
-- password and puts the connection string straight into Hyperdrive.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_connector') THEN
    CREATE ROLE mcp_connector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- What the connector may touch, and nothing more. No CREATE on any schema, so
-- it can't add tables, views or functions; no TRUNCATE anywhere.
GRANT USAGE ON SCHEMA public, staging TO mcp_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON customers, categories, products, orders, order_items TO mcp_connector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mcp_connector; -- for the identity columns
GRANT SELECT ON staging.flat_sales TO mcp_connector;                    -- compare_designs reads the old sheet

-- Row-level security does not apply to TRUNCATE, so nobody may TRUNCATE a
-- business table, not even the owner (who can grant it back for a real reason).
REVOKE TRUNCATE ON customers, categories, products, orders, order_items,
  staging.flat_sales, staging.sales_1nf, staging.orders_2nf, staging.products_2nf, staging.order_lines_2nf
  FROM PUBLIC, mcp_connector, CURRENT_USER;

-- Every table that holds a company's rows gets the same policy.
--   ENABLE: the policies apply to normal roles.
--   FORCE:  they apply to the table's owner too, so no role we connect as can
--           skip them by accident.
--   USING:      which rows a query may see, update or delete;
--   WITH CHECK: which rows it may insert or update to.
-- current_setting('app.tenant_id', true) is NULL when no company was set, and
-- org_id = NULL is never true: a query outside forTenant sees nothing and can
-- write nothing (failing closed).
-- The policy is for the connector and for the owner (CURRENT_USER), so the seed
-- script can work as the owner, one company at a time.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_lines_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s TO mcp_connector, CURRENT_USER '
      'USING (org_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END
$$;

COMMENT ON POLICY tenant_isolation ON orders IS
  'Rows of the company set by set_config(''app.tenant_id'', ..., true) in the current transaction only.';
