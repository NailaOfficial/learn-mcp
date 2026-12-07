-- 0013: sales reports as MCP tasks (step 14).
--
-- A task handle is the Workflow instance ID, which is already sales_reports.run_id,
-- so no new table is needed. Three things change on the run row:
--
--   report_months   how many months back from the end of report_year the report
--                   covers (12 = the calendar year, as in step 13). More than 12
--                   is a "large report": the task pauses in input_required and
--                   the Workflow waits for the starter to confirm it.
--   waiting_confirmation  the run is paused for that answer. It is a live run
--                   (one per company and year, like running and waiting_approval).
--   cancelled       the run was stopped on purpose: the user cancelled the task,
--                   declined the large report, did not answer in time, or was
--                   removed from the company while the run waited.
--
-- Everything else (RLS, grants, the one-live-run index idea) is as in 0012.
ALTER TABLE sales_reports ADD COLUMN report_months integer NOT NULL DEFAULT 12
  CHECK (report_months BETWEEN 1 AND 36);

ALTER TABLE sales_reports DROP CONSTRAINT sales_reports_status_check;
ALTER TABLE sales_reports ADD CONSTRAINT sales_reports_status_check
  CHECK (status IN ('running', 'waiting_confirmation', 'waiting_approval', 'published', 'refused', 'failed', 'cancelled'));

DROP INDEX sales_reports_one_live_run;
CREATE UNIQUE INDEX sales_reports_one_live_run ON sales_reports (org_id, report_year)
  WHERE status IN ('running', 'waiting_confirmation', 'waiting_approval');

COMMENT ON COLUMN sales_reports.report_months IS 'Months covered, counted back from the end of report_year. 12 is the calendar year; more than 12 needs the starter to confirm (step 14).';
