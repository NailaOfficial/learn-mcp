import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { pkr } from "../shared/format";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type Po = {
  po_no: string; status: "draft" | "submitted" | "received" | "cancelled"; supplier: string; supplier_email: string; lead_time_days: number; note: string | null;
  created_at: string; submitted_at: string | null; closed_at: string | null;
  lines: { sku: string; name: string; unit: string; quantity: number; unit_cost?: number; amount?: number }[]; total?: number;
};

const STATUS_TEXT = { draft: "Draft: not sent yet", submitted: "Submitted: on its way", received: "Received: stock added", cancelled: "Cancelled" } as const;

/** One purchase order as a card. It only shows: submit, receive and cancel are done by asking Claude, where the server checks who may. */
function PurchaseOrder() {
  const { isConnected, connectError, data, toolError } = useWidget<Po>("stockroom-po");
  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading the purchase order...</p>;
  // Staff get the order without any money (the server leaves the cost fields out); the card then shows quantities only.
  const showMoney = data.total !== undefined;
  return (
    <div>
      <h2>{data.po_no} <span className="badge">{STATUS_TEXT[data.status]}</span></h2>
      <div className="muted">
        {data.supplier} ({data.supplier_email}), lead time {data.lead_time_days} days. Created {data.created_at}
        {data.submitted_at ? `, submitted ${data.submitted_at}` : ""}{data.closed_at ? `, closed ${data.closed_at}` : ""}.
      </div>
      {data.note && <p>Note: {data.note}</p>}
      <div className="scroll">
        <table>
          <thead>
            <tr><th>SKU</th><th>Product</th><th className="num">Quantity</th>{showMoney && <th className="num">Unit cost</th>}{showMoney && <th className="num">Amount</th>}</tr>
          </thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.sku}><td>{l.sku}</td><td>{l.name}</td><td className="num">{l.quantity} {l.unit}</td>{showMoney && <td className="num">{pkr(l.unit_cost ?? 0)}</td>}{showMoney && <td className="num">{pkr(l.amount ?? 0)}</td>}</tr>
            ))}
            {showMoney && <tr><td colSpan={4}><strong>Total</strong></td><td className="num"><strong>{pkr(data.total ?? 0)}</strong></td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PurchaseOrder />
  </StrictMode>,
);
