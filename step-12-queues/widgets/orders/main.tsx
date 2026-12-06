import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { pkr } from "../shared/format";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Order = { order_no: string; order_date: string; customer: string; city: string; items: number; total: number };
type Page = { orders: Order[]; matching: { orders: number; total: number }; nextCursor: string | null };

/**
 * Orders table. Shows what list_orders returned, and loads the next page by
 * calling list_orders again through the host (same filters, cursor set), so the
 * server re-checks the signed-in company on every page.
 */
function OrdersTable() {
  const { app, isConnected, connectError, data, setData, toolError, input } = useWidget<Page>("stockroom-orders");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading orders...</p>;

  async function loadMore() {
    if (!app || !data?.nextCursor) return;
    setBusy(true);
    setProblem(null);
    try {
      // Same filters as the first call; only the cursor changes.
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor: data.nextCursor } });
      if (result.isError) {
        const first = result.content?.find((c) => c.type === "text");
        setProblem(first && "text" in first ? first.text : "Could not load the next page.");
      } else {
        const next = result.structuredContent as Page;
        setData({ ...next, orders: [...data.orders, ...next.orders] });
      }
    } catch {
      setProblem("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2>Orders</h2>
      <div className="muted">
        {data.matching.orders} matching orders, {pkr(data.matching.total)} in all. Showing {data.orders.length}.
      </div>
      {data.orders.length === 0 ? (
        <p className="muted">No orders match.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Date</th>
                <th>Customer</th>
                <th>City</th>
                <th className="num">Items</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.order_no}>
                  <td>{o.order_no}</td>
                  <td>{o.order_date}</td>
                  <td>{o.customer}</td>
                  <td>{o.city}</td>
                  <td className="num">{o.items}</td>
                  <td className="num">{pkr(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.nextCursor && (
        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={loadMore} disabled={busy}>
            {busy ? "Loading..." : "Load more"}
          </button>
        </div>
      )}
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
