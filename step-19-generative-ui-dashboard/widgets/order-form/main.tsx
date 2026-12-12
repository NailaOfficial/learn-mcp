import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { pkr } from "../shared/format";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type FormData = {
  customers: { name: string; city: string }[];
  products: { name: string; list_price: number }[];
  prefill: { customer: string | null; items: { product: string; quantity: number }[] };
};
type Created = { order_no: string; order_date: string; customer: string; city: string; total: number; items: { product: string; quantity: number; amount: number }[] };
type Line = { product: string; quantity: number };

/**
 * New order form. The customer and product lists come from the tool result
 * (only this company's customers and products). Pressing "Create order" calls
 * the create_order tool through the host, so the same checks, the same
 * transaction and the same row-level security run as if the model had called it.
 */
function OrderForm() {
  const { app, isConnected, connectError, data, toolError } = useWidget<FormData>("stockroom-order-form");
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  // Start from what the model already knows (for example "order 5 USB-C cables for Mehran").
  useEffect(() => {
    if (!data) return;
    setCustomer(data.prefill.customer ?? "");
    setLines(data.prefill.items.length ? data.prefill.items.map((i) => ({ ...i })) : [{ product: "", quantity: 1 }]);
  }, [data]);

  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading the order form...</p>;

  const prices = new Map(data.products.map((p) => [p.name.toLowerCase(), p.list_price]));
  const filled = lines.filter((l) => l.product.trim());
  const estimate = filled.reduce((sum, l) => sum + (prices.get(l.product.trim().toLowerCase()) ?? 0) * l.quantity, 0);
  const ready = customer.trim() !== "" && filled.length > 0 && filled.every((l) => Number.isInteger(l.quantity) && l.quantity >= 1);

  function setLine(index: number, patch: Partial<Line>) {
    setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  async function submit() {
    if (!app || !ready || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer: customer.trim(), items: filled.map((l) => ({ product: l.product.trim(), quantity: l.quantity })) },
      });
      if (result.isError) {
        // The server's message names what to fix, with close matches for a misspelt name.
        const first = result.content?.find((c) => c.type === "text");
        setProblem(first && "text" in first ? first.text : "The order was not created.");
      } else {
        setCreated(result.structuredContent as Created);
      }
    } catch {
      setProblem("Could not reach the server. Nothing was saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div>
        <h2>Order {created.order_no} created</h2>
        <div className="ok">
          {created.customer} ({created.city}), {created.order_date}, total {pkr(created.total)}
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {created.items.map((i) => (
              <li key={i.product}>
                {i.quantity} x {i.product}: {pkr(i.amount)}
              </li>
            ))}
          </ul>
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <button
            onClick={() => {
              setCreated(null);
              setCustomer("");
              setLines([{ product: "", quantity: 1 }]);
            }}
          >
            New order
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h2>New order</h2>
      <div className="muted">Pick a customer and products. Prices are today's list prices in PKR.</div>
      <div className="row" style={{ marginTop: 8 }}>
        <label htmlFor="customer">Customer</label>
        <input id="customer" list="customers" value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Customer name" style={{ flex: 1, minWidth: 180 }} />
        <datalist id="customers">
          {data.customers.map((c) => (
            <option key={c.name} value={c.name}>
              {c.city}
            </option>
          ))}
        </datalist>
      </div>
      {lines.map((line, index) => (
        <div key={index} className="row" style={{ marginTop: 6 }}>
          <input
            aria-label={`Product ${index + 1}`}
            list="products"
            value={line.product}
            onChange={(e) => setLine(index, { product: e.target.value })}
            placeholder="Product"
            style={{ flex: 1, minWidth: 180 }}
          />
          <input
            aria-label={`Quantity ${index + 1}`}
            type="number"
            min={1}
            max={10000}
            value={line.quantity}
            onChange={(e) => setLine(index, { quantity: Number(e.target.value) })}
            style={{ width: 80 }}
          />
          {lines.length > 1 && (
            <button aria-label={`Remove line ${index + 1}`} onClick={() => setLines((c) => c.filter((_, i) => i !== index))}>
              Remove
            </button>
          )}
        </div>
      ))}
      <datalist id="products">
        {data.products.map((p) => (
          <option key={p.name} value={p.name}>
            {pkr(p.list_price)}
          </option>
        ))}
      </datalist>
      <div className="row" style={{ marginTop: 8 }}>
        <button onClick={() => setLines((c) => (c.length < 20 ? [...c, { product: "", quantity: 1 }] : c))} disabled={lines.length >= 20}>
          Add product
        </button>
        <span className="muted">Estimated total {pkr(estimate)}</span>
        <span style={{ flex: 1 }} />
        <button className="primary" onClick={submit} disabled={!ready || busy}>
          {busy ? "Creating..." : "Create order"}
        </button>
      </div>
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
