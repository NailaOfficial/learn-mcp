import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { monthLabel, pkr } from "../shared/format";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Summary = {
  by: "month" | "product" | "customer";
  columns: string[];
  totals: { orders: number; revenue: number; average_order_value: number };
  rows: Record<string, string | number | boolean | null>[];
  moreGroups: number;
};

/**
 * Sales chart: horizontal bars of revenue for each group, drawn as plain HTML
 * and CSS (no chart library, so the file stays small). Bar widths use the
 * host's accent colour, so the chart matches light and dark themes.
 */
function SalesChart() {
  const { isConnected, connectError, data, toolError } = useWidget<Summary>("stockroom-sales");

  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading sales...</p>;

  const label = (row: Summary["rows"][number]) => {
    const text = String(row[data.by] ?? "");
    return data.by === "month" ? monthLabel(text) : text;
  };
  const max = Math.max(1, ...data.rows.map((r) => Number(r.revenue ?? 0)));

  return (
    <div>
      <h2>Revenue by {data.by}</h2>
      <div className="muted">
        {data.totals.orders} orders, {pkr(data.totals.revenue)} in all, average order {pkr(data.totals.average_order_value)}.
      </div>
      <div style={{ marginTop: 8 }}>
        {data.rows.map((row) => {
          const revenue = Number(row.revenue ?? 0);
          return (
            <div key={label(row)} className="row" style={{ flexWrap: "nowrap", marginBottom: 4 }}>
              <div style={{ width: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={label(row)}>
                {label(row)}
              </div>
              <div style={{ flex: 1, background: "var(--w-soft)", borderRadius: 4, height: 16 }}>
                <div
                  role="img"
                  aria-label={`${label(row)}: ${pkr(revenue)}`}
                  style={{ width: `${(revenue / max) * 100}%`, height: "100%", borderRadius: 4, background: "var(--w-accent)" }}
                />
              </div>
              <div className="muted" style={{ width: 110, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {pkr(revenue)}
              </div>
            </div>
          );
        })}
      </div>
      {data.moreGroups > 0 && <p className="muted">{data.moreGroups} more {data.by}s not shown.</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
