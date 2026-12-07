import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BarList, DataTable, KpiRow, Panel, TrendChart } from "../shared/parts";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Cell = string | number | null;
type PanelData =
  | { kind: "kpis"; title: string; cards: { label: string; value: number; format: "count" | "money" }[] }
  | { kind: "trend"; title: string; points: { label: string; value: number }[] }
  | { kind: "bars"; title: string; format: "count" | "money"; rows: { label: string; value: number; note: string | null }[] }
  | { kind: "table"; title: string; columns: string[]; rows: Record<string, Cell>[] }
  | { kind: "forecast"; title: string; history: { label: string; value: number }[]; projection: { label: string; value: number }[]; method: string }
  | { kind: "note"; title: string; text: string };
type Dashboard = { title: string; period: { from: string | null; to: string | null }; panels: PanelData[] };

/** The dashboard: the model picked which parts to show, the server filled them, this draws them in order. */
function DashboardView() {
  const { isConnected, connectError, data, toolError } = useWidget<Dashboard>("stockroom-dashboard");
  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading the dashboard...</p>;
  const period = data.period.from || data.period.to ? `${data.period.from ?? "start"} to ${data.period.to ?? "now"}` : "all orders";
  return (
    <div>
      <h2>{data.title}</h2>
      <div className="muted">{period}. Amounts in PKR.</div>
      {data.panels.map((p, i) => {
        if (p.kind === "kpis") return <Panel key={i} title={p.title}><KpiRow cards={p.cards} /></Panel>;
        if (p.kind === "trend") return <Panel key={i} title={p.title}><TrendChart points={p.points} /></Panel>;
        if (p.kind === "bars") return <Panel key={i} title={p.title}><BarList rows={p.rows} format={p.format} /></Panel>;
        if (p.kind === "table") return <Panel key={i} title={p.title}><DataTable columns={p.columns} rows={p.rows} /></Panel>;
        if (p.kind === "forecast")
          return (
            <Panel key={i} title={p.title} badge="estimate">
              <TrendChart points={p.history} estimate={p.projection} />
              <p className="muted">{p.method}</p>
            </Panel>
          );
        return <Panel key={i} title={p.title}><p className="muted">{p.text}</p></Panel>;
      })}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DashboardView />
  </StrictMode>,
);
