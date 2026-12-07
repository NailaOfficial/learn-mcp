-- 0009: the company playbook (step 10, Skills over MCP).
--
-- Each company can write down how IT wants its sales reviewed: which numbers
-- matter, how to treat returns, what tone to use. The server serves that text
-- as the company's own skill. It is stored like every other business row: it
-- carries org_id, and row-level security keeps one company's playbook away from
-- every other company, in the shared database and the dedicated one.
CREATE TABLE company_playbook (
  org_id     text        PRIMARY KEY CHECK (org_id <> ''),
  body       text        NOT NULL CHECK (body <> '' AND length(body) <= 4000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text        NOT NULL
);

COMMENT ON TABLE company_playbook IS 'Each company''s own notes for the monthly sales review. Served to that company only, as a skill.';

GRANT SELECT, INSERT, UPDATE ON company_playbook TO mcp_connector;
REVOKE TRUNCATE ON company_playbook FROM PUBLIC, mcp_connector, CURRENT_USER;

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbook TO mcp_connector, CURRENT_USER
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
