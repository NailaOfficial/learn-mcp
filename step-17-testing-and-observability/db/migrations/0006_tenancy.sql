-- 0006: which database each company lives in, and each company's settings.
--
-- Applied to EVERY tenant database (the shared one and each dedicated one),
-- like every migration, so all databases have the same schema
-- (npm run db:migrate migrates them all).
--
-- tenants: the tenant router's map. Only the shared database's copy is read:
-- a company with no row is on the shared tier. A dedicated company has a row
-- naming the Hyperdrive binding of its own database. Rows are written by the
-- owner only (npm run tenant:set-tier); the connector may only read its own
-- company's row, under the same row-level security as everything else.

CREATE TABLE tenants (
  org_id     text        PRIMARY KEY CHECK (org_id <> ''),
  tier       text        NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  db_binding text        NOT NULL CHECK (db_binding IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'shared') = (db_binding = 'HYPERDRIVE'))
);

-- Per-company settings (book lesson 19.11: per-company rules without
-- per-company code). Read through the tenant router, cached in Workers KV
-- under org:<orgId>:settings.
CREATE TABLE company_settings (
  org_id                  text          PRIMARY KEY CHECK (org_id <> ''),
  currency                text          NOT NULL DEFAULT 'PKR' CHECK (currency IN ('PKR', 'USD', 'AED', 'SAR', 'GBP', 'EUR')),
  fiscal_year_start_month integer       NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at              timestamptz   NOT NULL DEFAULT now(),
  updated_by              text          NOT NULL
);

COMMENT ON TABLE tenants IS 'Tier and database of each company that is not on the shared tier. Read by the tenant router.';
COMMENT ON TABLE company_settings IS 'Each company''s settings: currency, fiscal year start month, sales alert threshold.';

GRANT SELECT ON tenants TO mcp_connector;
GRANT SELECT, INSERT, UPDATE ON company_settings TO mcp_connector;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, mcp_connector, CURRENT_USER;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.tenants', 'public.company_settings'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s TO mcp_connector, CURRENT_USER '
      'USING (org_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END
$$;
