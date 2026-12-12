-- 0001: the least-privilege role, the tenant router's map and each company's settings.
--
-- Two roles (book lessons 19.8 to 19.10):
--   - the OWNER (neondb_owner on Neon) runs these migrations and owns the tables;
--   - mcp_connector is what the Worker logs in as, through Hyperdrive. It can read and write
--     business rows, but can't change the schema, can't TRUNCATE, and has no BYPASSRLS, so the
--     row-level security policies always apply to it.
-- The role is created WITHOUT a password and without LOGIN, so nothing secret is in git.
-- `npm run db:connector` gives it LOGIN and a random password and puts the connection string
-- straight into Hyperdrive.
--
-- Applied to EVERY tenant database (the shared one and each dedicated one), like every migration.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_connector') THEN
    CREATE ROLE mcp_connector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO mcp_connector;

-- tenants: which database each company lives in. Only the shared database's copy is read: a
-- company with no row is on the shared tier. Written by the owner only (npm run tenant:set-tier).
CREATE TABLE tenants (
  org_id     text        PRIMARY KEY CHECK (org_id <> ''),
  tier       text        NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  db_binding text        NOT NULL CHECK (db_binding IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'shared') = (db_binding = 'HYPERDRIVE'))
);

-- Per-company rules without per-company code (book lesson 19.11). po_approval_limit: a purchase
-- order whose total is above it can only be submitted by an admin (0 means no limit).
CREATE TABLE company_settings (
  org_id                  text           PRIMARY KEY CHECK (org_id <> ''),
  currency                text           NOT NULL DEFAULT 'PKR' CHECK (currency IN ('PKR', 'USD', 'AED', 'SAR', 'GBP', 'EUR')),
  fiscal_year_start_month integer        NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  po_approval_limit       numeric(14, 2) NOT NULL DEFAULT 0 CHECK (po_approval_limit >= 0),
  updated_at              timestamptz    NOT NULL DEFAULT now(),
  updated_by              text           NOT NULL
);

COMMENT ON TABLE tenants IS 'Tier and database of each company that is not on the shared tier. Read by the tenant router.';
COMMENT ON TABLE company_settings IS 'Each company''s settings: currency, fiscal year start month, purchase order approval limit.';

GRANT SELECT ON tenants TO mcp_connector;
GRANT SELECT, INSERT, UPDATE ON company_settings TO mcp_connector;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, mcp_connector, CURRENT_USER;

-- ENABLE: the policies apply to normal roles. FORCE: they apply to the table's owner too.
-- current_setting('app.tenant_id', true) is NULL when no company was set, and org_id = NULL is
-- never true: a query outside forTenant sees nothing and can write nothing (failing closed).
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
