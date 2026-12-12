import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { KpiRow, Panel } from "../shared/parts";
import "../shared/styles.css";
import { useWidget } from "../shared/useWidget";

type PlanInfo = { code: string; name: string; monthly_units: number; price_usd_cents: number; background_jobs: boolean };
type MyPlan = {
  plan: PlanInfo;
  status: string;
  used: number;
  limit: number;
  remaining: number;
  percent_used: number;
  resets_on: string;
  upgrade_available: boolean;
  next_plan: string | null;
  plans: PlanInfo[];
};

const price = (cents: number) => (cents === 0 ? "free" : `$${(cents / 100).toFixed(0)} a month`);

/**
 * Plan and usage. There is deliberately NO checkout, button or card field here: the paid-plan check lives on the
 * server, and an admin upgrades by asking the assistant (upgrade_plan), which gives a payment link that opens
 * outside the chat. The widget only shows what the server says.
 */
function PlanView() {
  const { isConnected, connectError, data, toolError } = useWidget<MyPlan>("stockroom-plan");
  if (connectError) return <p className="error">Could not connect to the host: {connectError.message}</p>;
  if (toolError) return <p className="error">{toolError}</p>;
  if (!isConnected || !data) return <p className="muted">Loading your plan...</p>;
  const high = data.percent_used >= 80;
  return (
    <div>
      <h2>
        {data.plan.name} plan <span className="muted">({data.status})</span>
      </h2>
      <KpiRow cards={[{ label: "Units used this month", value: data.used, format: "count" }, { label: "Units left", value: data.remaining, format: "count" }, { label: "Monthly limit", value: data.limit, format: "count" }]} />
      <div className="bar-track" role="img" aria-label={`${data.percent_used} percent of the monthly allowance used`} style={{ marginTop: 8 }}>
        <div className="bar-fill" style={{ width: `${data.percent_used}%`, opacity: high ? 1 : 0.8 }} />
      </div>
      <div className="muted">
        {data.percent_used}% used. The allowance starts again on {data.resets_on}. Reports and bulk imports: {data.plan.background_jobs ? "included" : "not included"}.
      </div>
      {data.plans.length > 0 && (
        <Panel title="Plans">
          {data.plans.map((p) => (
            <div key={p.code} className="bar-row">
              <div className="bar-label">
                {p.name}
                {p.code === data.plan.code ? " (yours)" : ""}
              </div>
              <div className="bar-value muted">
                {p.monthly_units} units, {price(p.price_usd_cents)}, reports {p.background_jobs ? "yes" : "no"}
              </div>
            </div>
          ))}
        </Panel>
      )}
      {data.upgrade_available && <p className="muted">To upgrade, a company admin asks the assistant to upgrade to {data.next_plan}. Payment opens outside the chat.</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlanView />
  </StrictMode>,
);
