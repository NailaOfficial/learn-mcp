import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { monthLabel, pkr } from "../shared/format";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Group = { name: string; units: number; revenue: number };
type Summary = { year: number; orders: number; lines: number; units: number; revenue: number; months: { month: string; units: number; revenue: number }[]; top_products: Group[]; top_customers: Group[] };
type Run = {
  run_id: string;
  year: number;
  months?: number;
  status: "running" | "waiting_confirmation" | "waiting_approval" | "published" | "refused" | "failed" | "cancelled";
  current_step: string;
  pages_done: number;
  pages_total: number | null;
  reason: string | null;
  summary: Summary | null;
};
/** generate_sales_report returns a run_id; get_report_status returns runs. The widget accepts either. */
type Data = { run_id?: string; runs?: Run[] };

const LABEL: Record<Run["status"], string> = {
  running: "Working",
  waiting_confirmation: "Waiting for your confirmation",
  waiting_approval: "Report built, waiting for an admin to approve it",
  published: "Report built and published",
  refused: "Not published",
  failed: "Failed",
  cancelled: "Cancelled",
};
/** Nothing more will change without a person doing something, so the widget stops asking. */
const SETTLED: Run["status"][] = ["waiting_confirmation", "waiting_approval", "published", "refused", "failed", "cancelled"];
const POLL_MS = 3000;

function Bars({ title, rows }: { title: string; rows: Group[] }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div className="muted">{title}</div>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td className="num">{r.units}</td>
              <td className="num">{pkr(r.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Report task status. Shows progress while the Workflow runs and the finished
 * report afterwards. It asks the server for the run again through the host
 * (get_report_status), so the company is checked on every poll. It uses only
 * standard MCP Apps calls: the protocol-level Tasks (tasks/get) belong to the
 * client, the widget just reads the same run the task is made from.
 */
function TaskStatus() {
  const { app, isConnected, connectError, data, toolError } = useWidget<Data>("stockroom-task-status");
  const [run, setRun] = useState<Run | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const runId = data?.run_id ?? data?.runs?.[0]?.run_id ?? null;
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (data?.runs?.[0]) setRun(data.runs[0]);
  }, [data]);

  useEffect(() => {
    if (!app || !runId) return;
    let stopped = false;
    async function poll() {
      try {
        const result = await app!.callServerTool({ name: "get_report_status", arguments: { run_id: runId } });
        if (stopped) return;
        if (result.isError) {
          const first = result.content?.find((c) => c.type === "text");
          setProblem(first && "text" in first ? first.text : "Could not read the report.");
          return;
        }
        setProblem(null);
        const next = (result.structuredContent as { runs: Run[] }).runs[0];
        if (next) {
          setRun(next);
          if (SETTLED.includes(next.status)) return; // done: stop asking
        }
      } catch {
        if (!stopped) setProblem("Could not reach the server. Trying again.");
      }
      if (!stopped) timer.current = window.setTimeout(poll, POLL_MS);
    }
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer.current);
    };
  }, [app, runId]);

  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !runId) return <p className="muted">Starting the report...</p>;
  if (!run) return <p className="muted">Reading the report...</p>;

  const pct = run.pages_total ? Math.min(100, Math.round((run.pages_done / run.pages_total) * 100)) : run.status === "running" ? 0 : null;
  return (
    <div>
      <h2>Sales report, {run.months && run.months !== 12 ? `${run.months} months to Dec ${run.year}` : run.year}</h2>
      <div className="muted">{LABEL[run.status]}</div>
      {run.summary && run.summary.months.length > 0 && run.months && run.months !== 12 && (
        <div className="muted">Orders found: {run.summary.months[0]!.month} to {run.summary.months[run.summary.months.length - 1]!.month}</div>
      )}
      {run.status === "running" && (
        <div style={{ marginTop: 8 }}>
          <div style={{ height: 8, borderRadius: 4, background: "var(--w-soft)", overflow: "hidden" }} role="progressbar" aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${pct ?? 0}%`, height: "100%", background: "var(--w-accent)", transition: "width .4s" }} />
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            {run.current_step}
            {run.pages_total != null ? ` (${run.pages_done} of ${run.pages_total} pages)` : ""}
          </div>
        </div>
      )}
      {run.status === "waiting_confirmation" && <p className="ok">This report covers more than a year of orders. Answer the confirmation question in the chat to continue.</p>}
      {run.reason && run.status !== "running" && <p className="ok">{run.reason}</p>}
      {run.summary && (
        <div>
          <div className="row" style={{ marginTop: 8 }}>
            <span>{run.summary.orders} orders</span>
            <span>{run.summary.units} units</span>
            <strong>{pkr(run.summary.revenue)}</strong>
          </div>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Units</th>
                <th className="num">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {run.summary.months.map((m) => (
                <tr key={m.month}>
                  <td>{monthLabel(m.month)}</td>
                  <td className="num">{m.units}</td>
                  <td className="num">{pkr(m.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Bars title="Top products" rows={run.summary.top_products} />
          <Bars title="Top customers" rows={run.summary.top_customers} />
        </div>
      )}
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
