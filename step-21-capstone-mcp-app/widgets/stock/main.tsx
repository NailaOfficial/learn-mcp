import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { pkr } from "../shared/format";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Product = { sku: string; name: string; unit: string; supplier: string; on_hand: number; on_order: number; reorder_point: number; low: boolean };
type Page = { products: Product[]; matching: { products: number; low: number; stock_value?: number }; nextCursor: string | null };

/**
 * Stock table. Shows what list_products returned, and loads the next page by calling list_products again
 * through the host (same filters, cursor set), so the server re-checks the signed-in company on every page.
 */
function StockTable() {
  const { app, isConnected, connectError, data, setData, toolError, input } = useWidget<Page>("stockroom-stock");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading stock...</p>;

  async function loadMore() {
    if (!app || !data?.nextCursor) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({ name: "list_products", arguments: { ...input, cursor: data.nextCursor } });
      if (result.isError) {
        const first = result.content?.find((c) => c.type === "text");
        setProblem(first && "text" in first ? first.text : "Could not load the next page.");
      } else {
        const next = result.structuredContent as Page;
        setData({ ...next, products: [...data.products, ...next.products] });
      }
    } catch {
      setProblem("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2>Stock</h2>
      <div className="muted">
        {data.matching.products} products, {data.matching.low} low{data.matching.stock_value !== undefined ? `, stock worth ${pkr(data.matching.stock_value)} (these products only)` : ""}. Showing {data.products.length}.
      </div>
      {data.products.length === 0 ? (
        <p className="muted">No products match.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th>Supplier</th>
                <th className="num">On hand</th>
                <th className="num">On order</th>
                <th className="num">Reorder at</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.products.map((p) => (
                <tr key={p.sku}>
                  <td>{p.sku}</td>
                  <td>{p.name}</td>
                  <td>{p.supplier}</td>
                  <td className="num">{p.on_hand} {p.unit}</td>
                  <td className="num">{p.on_order}</td>
                  <td className="num">{p.reorder_point}</td>
                  {/* Text as well as colour, so the status never depends on colour alone. */}
                  <td>{p.low ? <span className="badge" style={{ color: "var(--w-danger)" }}>Reorder</span> : <span className="badge">OK</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.nextCursor && (
        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={loadMore} disabled={busy}>{busy ? "Loading..." : "Load more"}</button>
        </div>
      )}
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StockTable />
  </StrictMode>,
);
