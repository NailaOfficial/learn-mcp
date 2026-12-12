-- 0012: durable sales reports (step 13, Workflows).
--
-- A Cloudflare Workflow builds a year's sales report in named steps and waits
-- for an admin to approve it before it is published. The Workflow itself keeps
-- the step results; this table is what the MCP tools read. One row per run:
-- the run ID (also the Workflow instance ID), who started it, which year,
-- where it is now, and the finished summary.
--
-- Why the status lives here too and not only in the Workflow: the status tool
-- must answer "which step is it on, and is it mine?" with the same row-level
-- security as every other business table. The Workflow updates this row at each
-- step with an UPDATE that sets the same answer again, so a retried step
-- changes nothing the second time.
--
-- Same company rule as every table: org_id on the row, forced RLS, the company
-- set per transaction. The Workflow runs with no request, so it sets the
-- company from the tenant envelope it was started with.
CREATE TABLE sales_reports (
  run_id        text        PRIMARY KEY CHECK (run_id ~ '^[A-Za-z0-9-]{8,64}$'),
  org_id        text        NOT NULL CHECK (org_id <> ''),
  started_by    text        NOT NULL,
  request_id    text        NOT NULL,
  report_year   integer     NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  status        text        NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'waiting_approval', 'published', 'refused', 'failed')),
  current_step  text        NOT NULL DEFAULT 'starting' CHECK (length(current_step) <= 80),
  pages_done    integer     NOT NULL DEFAULT 0 CHECK (pages_done >= 0),
  pages_total   integer     CHECK (pages_total IS NULL OR pages_total >= 0),
  summary       jsonb,
  approved_by   text,
  published_at  timestamptz,
  reason        text        CHECK (reason IS NULL OR length(reason) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, run_id)
);

-- One live report per company and year: starting the same report twice finds
-- the first run instead of making a second one.
CREATE UNIQUE INDEX sales_reports_one_live_run ON sales_reports (org_id, report_year)
  WHERE status IN ('running', 'waiting_approval');
CREATE INDEX sales_reports_by_company ON sales_reports (org_id, created_at DESC);

COMMENT ON TABLE sales_reports IS 'One durable sales report run (step 13). The Workflow updates it at every step; updating again with the same values is harmless, so retries are safe.';

GRANT SELECT, INSERT, UPDATE ON sales_reports TO mcp_connector;
REVOKE TRUNCATE ON sales_reports FROM PUBLIC, mcp_connector, CURRENT_USER;

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_reports TO mcp_connector, CURRENT_USER
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
