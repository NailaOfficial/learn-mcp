import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { pkr } from "../shared/format";
import "../shared/styles.css";
import { Panel } from "../shared/parts";
import { useWidget } from "../shared/useWidget";

type Line = { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number; quantity: number; amount?: number };
type Group = { supplier: string; lead_time_days: number; total?: number; lines: Line[] };
type Data = { groups: Group[]; products_to_reorder: number; total?: number };

/**
 * Reorder suggestions, one box per supplier. The button creates a DRAFT purchase order through the host
 * (create_purchase_order): nothing is sent to the supplier, and the same request_ref is reused if the person
 * presses it twice, so it can't make two orders.
 */
function Reorder() {
  const { app, isConnected, connectError, data, toolError } = useWidget<Data>("stockroom-reorder");
  const [made, setMade] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refs] = useState(() => new Map<string, string>());

  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Working out what to reorder...</p>;

  async function createDraft(g: Group) {
    if (!app) return;
    setBusy(g.supplier);
    setProblem(null);
    if (!refs.has(g.supplier)) refs.set(g.supplier, crypto.randomUUID());
    try {
      const result = await app.callServerTool({
        name: "create_purchase_order",
        arguments: { supplier: g.supplier, lines: g.lines.map((l) => ({ sku: l.sku, quantity: l.quantity })), request_ref: refs.get(g.supplier) },
      });
      const first = result.content?.find((c) => c.type === "text");
      const text = first && "text" in first ? first.text : "";
      if (result.isError) setProblem(text || "Could not create the order.");
      else setMade((m) => ({ ...m, [g.supplier]: String((result.structuredContent as { po_no?: string } | undefined)?.po_no ?? "draft") }));
    } catch {
      setProblem("Could not reach the server. Try again.");
    } finally {
      setBusy(null);
    }
  }

  if (data.groups.length === 0) return <p className="ok">Nothing needs reordering: every product is above its reorder point.</p>;
  return (
    <div>
      <h2>Reorder suggestions</h2>
      <div className="muted">{data.products_to_reorder} products from {data.groups.length} supplier(s){data.total !== undefined ? `, about ${pkr(data.total)}` : ""}.</div>
      {data.groups.map((g) => (
        <Panel key={g.supplier} title={g.supplier} badge={`${g.lead_time_days} days`}>
          <div className="scroll">
            <table>
              <thead>
                <tr><th>SKU</th><th>Product</th><th className="num">On hand</th><th className="num">On order</th><th className="num">Order</th>{data.total !== undefined && <th className="num">Amount</th>}</tr>
              </thead>
              <tbody>
                {g.lines.map((l) => (
                  <tr key={l.sku}>
                    <td>{l.sku}</td><td>{l.name}</td><td className="num">{l.on_hand} {l.unit}</td><td className="num">{l.on_order} {l.unit}</td><td className="num">{l.quantity} {l.unit}</td>{l.amount !== undefined && <td className="num">{pkr(l.amount)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            {g.total !== undefined && <strong>{pkr(g.total)}</strong>}
            {made[g.supplier] ? (
              <span className="ok">Draft {made[g.supplier]} created. Nothing was sent to the supplier.</span>
            ) : (
              <button className="primary" onClick={() => createDraft(g)} disabled={busy !== null}>
                {busy === g.supplier ? "Creating..." : "Create draft order"}
              </button>
            )}
          </div>
        </Panel>
      ))}
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Reorder />
  </StrictMode>,
);
