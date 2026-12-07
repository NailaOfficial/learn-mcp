-- A report for 12 months and a report for 18 months ending the same year are different reports.
-- One live run per company, year AND number of months, so a 12 month run that waits for approval
-- does not stop an 18 month report from being started (found in the live ChatGPT test).
DROP INDEX sales_reports_one_live_run;
CREATE UNIQUE INDEX sales_reports_one_live_run ON sales_reports (org_id, report_year, report_months)
  WHERE status IN ('running', 'waiting_confirmation', 'waiting_approval');
