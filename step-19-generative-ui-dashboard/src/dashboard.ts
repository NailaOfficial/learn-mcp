import { z } from "zod";
import type { Tx } from "./db";
import { SALES, answerQuestion } from "./sales";

/**
 * Step 19: the intent-driven dashboard. This is the "approved parts" kind of generative UI (book 20.10): the
 * model does not draw anything. It picks, from a fixed list of parts, which ones answer the user's question, and
 * the server fills each part with live data from fixed, tenant-scoped SQL. The widget (widgets/dashboard) knows
 * how to draw each part. A new part is one entry in PANELS, one builder here and one drawing in the widget.
 */
export const PANELS = ["kpis", "monthly_trend", "top_products", "top_customers", "recent_orders", "forecast"] as const;
export type PanelName = (typeof PANELS)[number];

/** What each part shows, in the words the tool description uses to teach the model when to pick it. */
export const PANEL_HELP: Record<PanelName, string> = {
  kpis: "headline numbers: orders, revenue, average order value and customers for the period",
  monthly_trend: "revenue for each month as a line chart (how sales moved over time)",
  top_products: "the best-selling products by revenue as bars",
  top_customers: "the biggest customers by revenue as bars",
  recent_orders: "the latest orders as a small table",
  forecast: "an estimate of the next three months from the monthly trend (a straight-line estimate, clearly labelled as an estimate)",
};

export const DashboardRange = z.object({ from: z.string().nullable(), to: z.string().nullable() });
const Num = z.number();
const KpiPanel = z.object({ kind: z.literal("kpis"), title: z.string(), cards: z.array(z.object({ label: z.string(), value: Num, format: z.enum(["count", "money"]) })) });
const TrendPanel = z.object({ kind: z.literal("trend"), title: z.string(), points: z.array(z.object({ label: z.string(), value: Num })) });
const BarsPanel = z.object({ kind: z.literal("bars"), title: z.string(), rows: z.array(z.object({ label: z.string(), value: Num, note: z.string().nullable() })), format: z.enum(["count", "money"]) });
const TablePanel = z.object({ kind: z.literal("table"), title: z.string(), columns: z.array(z.string()), rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))) });
const ForecastPanel = z.object({
  kind: z.literal("forecast"),
  title: z.string(),
  history: z.array(z.object({ label: z.string(), value: Num })),
  projection: z.array(z.object({ label: z.string(), value: Num })),
  method: z.string(),
});
const NotePanel = z.object({ kind: z.literal("note"), title: z.string(), text: z.string() });
export const PanelSchema = z.discriminatedUnion("kind", [KpiPanel, TrendPanel, BarsPanel, TablePanel, ForecastPanel, NotePanel]);
export type Panel = z.infer<typeof PanelSchema>;
export const DashboardSchema = z.object({ title: z.string(), period: DashboardRange, panels: z.array(PanelSchema) });
export type Dashboard = z.infer<typeof DashboardSchema>;

/** Ordinary least squares on the points 0..n-1. Returns the slope and intercept of the best straight line. */
export function fitLine(values: number[]): { slope: number; intercept: number } {
  const n = values.length;
  if (n === 0) return { slope: 0, intercept: 0 };
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  values.forEach((y, x) => {
    num += (x - meanX) * (y - meanY);
    den += (x - meanX) ** 2;
  });
  const slope = den === 0 ? 0 : num / den;
  return { slope, intercept: meanY - slope * meanX };
}

/** "2026-11" + 1 = "2026-12", "2026-12" + 1 = "2027-01". */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) + n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * A straight-line estimate of the next `ahead` months from the last up to six months. It never goes below zero and is
 * rounded to the nearest rupee. Needs at least three months; with fewer there is nothing honest to say.
 */
export function forecastMonths(history: { month: string; revenue: number }[], ahead = 3): { month: string; revenue: number }[] | null {
  const used = history.slice(-6);
  if (used.length < 3) return null;
  const { slope, intercept } = fitLine(used.map((h) => h.revenue));
  const last = used[used.length - 1]!.month;
  return Array.from({ length: ahead }, (_, i) => ({ month: addMonths(last, i + 1), revenue: Math.max(0, Math.round(intercept + slope * (used.length + i))) }));
}

const money = (n: unknown) => Number(n ?? 0);

/** Builds the requested parts, in the requested order, for one company. Reads only; every query carries the company. */
export async function buildDashboard(tx: Tx, orgId: string, input: { title: string; from: string | null; to: string | null; panels: PanelName[] }): Promise<Dashboard> {
  const f = { from: input.from, to: input.to, limit: 8 };
  const panels: Panel[] = [];
  // The monthly numbers are used by two parts; read them once.
  let monthly: { month: string; orders: number; revenue: number }[] | null = null;
  const getMonthly = async () => (monthly ??= ((await answerQuestion(tx, "monthly_revenue", orgId, f)).rows as unknown as { month: string; orders: number; revenue: number }[]));

  for (const name of input.panels) {
    if (name === "kpis") {
      const rows = await tx.query(
        `${SALES} SELECT count(DISTINCT order_id)::int AS orders, coalesce(round(sum(amount), 2), 0)::float8 AS revenue, count(DISTINCT customer_id)::int AS customers FROM sales`,
        [orgId, f.from, f.to],
      );
      const r = rows[0] ?? {};
      const orders = Number(r.orders ?? 0);
      const revenue = money(r.revenue);
      panels.push({
        kind: "kpis",
        title: "Headline numbers",
        cards: [
          { label: "Orders", value: orders, format: "count" },
          { label: "Revenue", value: revenue, format: "money" },
          { label: "Average order", value: orders ? Math.round((revenue / orders) * 100) / 100 : 0, format: "money" },
          { label: "Customers", value: Number(r.customers ?? 0), format: "count" },
        ],
      });
    } else if (name === "monthly_trend") {
      const m = await getMonthly();
      panels.push(m.length ? { kind: "trend", title: "Revenue by month", points: m.map((x) => ({ label: x.month, value: money(x.revenue) })) } : { kind: "note", title: "Revenue by month", text: "There are no orders in this period." });
    } else if (name === "top_products") {
      const r = (await answerQuestion(tx, "top_products", orgId, f)).rows;
      panels.push({ kind: "bars", title: "Top products by revenue", format: "money", rows: r.map((x) => ({ label: String(x.product), value: money(x.revenue), note: `${x.units} units` })) });
    } else if (name === "top_customers") {
      const r = (await answerQuestion(tx, "best_customers", orgId, f)).rows;
      panels.push({ kind: "bars", title: "Top customers by revenue", format: "money", rows: r.map((x) => ({ label: String(x.customer), value: money(x.revenue), note: `${x.orders} orders, ${x.city}` })) });
    } else if (name === "recent_orders") {
      const rows = await tx.query(
        `${SALES}
         SELECT s.order_no, to_char(s.order_date, 'YYYY-MM-DD') AS date, cu.name AS customer, round(sum(s.amount), 2)::float8 AS total
         FROM sales AS s JOIN customers AS cu ON cu.org_id = s.org_id AND cu.customer_id = s.customer_id
         GROUP BY s.order_no, s.order_date, s.order_id, cu.name ORDER BY s.order_date DESC, s.order_id DESC LIMIT 8`,
        [orgId, f.from, f.to],
      );
      panels.push({ kind: "table", title: "Latest orders", columns: ["order_no", "date", "customer", "total"], rows: rows.map((r) => ({ order_no: String(r.order_no), date: String(r.date), customer: String(r.customer), total: money(r.total) })) });
    } else if (name === "forecast") {
      const m = await getMonthly();
      const proj = forecastMonths(m.map((x) => ({ month: x.month, revenue: money(x.revenue) })));
      panels.push(
        proj
          ? {
              kind: "forecast",
              title: "Estimate for the next three months",
              history: m.slice(-6).map((x) => ({ label: x.month, value: money(x.revenue) })),
              projection: proj.map((p) => ({ label: p.month, value: p.revenue })),
              method: "A straight line through the last up to six months of revenue. It is an estimate, not a prediction: it does not know about seasons, promotions or new customers.",
            }
          : { kind: "note", title: "Forecast", text: "A forecast needs at least three months of orders in the period, and there are fewer." },
      );
    }
  }
  return { title: input.title, period: { from: input.from, to: input.to }, panels };
}

/** The text a client without widgets shows: one short block for each part. */
export function dashboardText(d: Dashboard): string {
  const out: string[] = [`${d.title}${d.period.from || d.period.to ? ` (${d.period.from ?? "start"} to ${d.period.to ?? "now"})` : ""}`];
  for (const p of d.panels) {
    if (p.kind === "kpis") out.push(`${p.title}: ` + p.cards.map((c) => `${c.label} ${c.value}`).join(", "));
    else if (p.kind === "trend") out.push(`${p.title}: ` + p.points.map((x) => `${x.label} ${x.value}`).join(", "));
    else if (p.kind === "bars") out.push(`${p.title}: ` + p.rows.map((x) => `${x.label} ${x.value}`).join(", "));
    else if (p.kind === "table") out.push(`${p.title}: ` + p.rows.map((r) => `${r.order_no} ${r.customer} ${r.total}`).join("; "));
    else if (p.kind === "forecast") out.push(`${p.title} (estimate): ` + p.projection.map((x) => `${x.label} ${x.value}`).join(", ") + `. ${p.method}`);
    else out.push(`${p.title}: ${p.text}`);
  }
  return out.join("\n");
}
