-- 0011: bulk order imports (step 12, Queues).
--
-- An admin pastes a CSV of orders. The server saves one `imports` row and one
-- `import_rows` row per CSV line (all "pending"), then puts the lines on a
-- queue, in small groups. A queue consumer creates the orders in the
-- background and marks each line "created", "failed" or "skipped".
--
-- Why a row per line, and not a counter on the import: a queue delivers a
-- message at least once, so the same group can arrive twice. Marking a line is
-- an UPDATE that sets the same answer again, so a second delivery changes
-- nothing; a counter would count the line twice. The import's progress is
-- always counted from these rows.
--
-- Both tables carry org_id and the same forced row-level security as every
-- other business table, so the consumer (which runs with no request) still
-- sees one company at a time: it sets the company with forTenant first.
CREATE TABLE imports (
  id         text        PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9-]{8,64}$'),
  org_id     text        NOT NULL CHECK (org_id <> ''),
  created_by text        NOT NULL,
  request_id text        NOT NULL,
  total_rows integer     NOT NULL CHECK (total_rows BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE TABLE import_rows (
  org_id     text    NOT NULL CHECK (org_id <> ''),
  import_id  text    NOT NULL,
  row_no     integer NOT NULL CHECK (row_no >= 1),
  status     text    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'failed', 'skipped')),
  order_no   text,
  problem    text    CHECK (problem IS NULL OR length(problem) <= 300),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE imports IS 'One bulk order import started by an admin (step 12). Progress is counted from import_rows.';
COMMENT ON TABLE import_rows IS 'One CSV line of an import. Marked once by the queue consumer; marking again is harmless, so redelivery is safe.';

GRANT SELECT, INSERT ON imports TO mcp_connector;
GRANT SELECT, INSERT, UPDATE ON import_rows TO mcp_connector;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC, mcp_connector, CURRENT_USER;

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports TO mcp_connector, CURRENT_USER
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows TO mcp_connector, CURRENT_USER
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
