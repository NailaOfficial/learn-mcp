import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BarList, DataTable, KpiRow, Panel } from "../shared/parts";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Dashboard = {
  title: string;
  panels: string[];
  kpis?: { products: number; stock_value?: number; low_stock: number; open_orders: number; open_order_value?: number };
  low_stock?: { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number }[];
  top_sellers?: { sku: string; name: string; units: number }[];
  open_orders?: { po_no: string; supplier: string; submitted_at: string | null; total?: number }[];
  weekly_sales?: { week: string; units: number }[];
};

/** The dashboard: the model picked which parts to show, the server filled them, this draws them in the order asked. */
function DashboardView() {
  const { isConnected, connectError, data, toolError } = useWidget<Dashboard>("stockroom-inventory-dashboard");
  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading the dashboard...</p>;
  return (
    <div>
      <h2>{data.title}</h2>
      {data.panels.map((name) => {
        if (name === "kpis" && data.kpis) {
          const k = data.kpis;
          return (
            <Panel key={name} title="Headline numbers">
              <KpiRow cards={[
                { label: "Products", value: k.products, format: "count" },
                // The server leaves the two money cards out for staff, so they are added only when present.
                ...(k.stock_value !== undefined ? [{ label: "Stock value", value: k.stock_value, format: "money" as const }] : []),
                { label: "At or under reorder point", value: k.low_stock, format: "count" },
                { label: "Open purchase orders", value: k.open_orders, format: "count" },
                ...(k.open_order_value !== undefined ? [{ label: "Value on order", value: k.open_order_value, format: "money" as const }] : []),
              ]} />
            </Panel>
          );
        }
        if (name === "low_stock" && data.low_stock) {
          return (
            <Panel key={name} title="Closest to running out">
              <DataTable columns={["sku", "name", "unit", "on_hand", "on_order", "reorder_point"]} rows={data.low_stock} />
            </Panel>
          );
        }
        if (name === "top_sellers" && data.top_sellers) {
          return (
            <Panel key={name} title="Top sellers, last 30 days (units)">
              <BarList format="count" rows={data.top_sellers.map((r) => ({ label: r.name, value: r.units, note: r.sku }))} />
            </Panel>
          );
        }
        if (name === "open_orders" && data.open_orders) {
          return (
            <Panel key={name} title="Open purchase orders">
              {data.open_orders.length === 0 ? <p className="muted">None on its way.</p> : <DataTable columns={data.open_orders.some((o) => o.total !== undefined) ? ["po_no", "supplier", "submitted_at", "total"] : ["po_no", "supplier", "submitted_at"]} rows={data.open_orders} />}
            </Panel>
          );
        }
        if (name === "weekly_sales" && data.weekly_sales) {
          return (
            <Panel key={name} title="Units sold per week">
              <BarList format="count" rows={data.weekly_sales.map((r) => ({ label: `Week of ${r.week}`, value: r.units }))} />
            </Panel>
          );
        }
        return null;
      })}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DashboardView />
  </StrictMode>,
);
