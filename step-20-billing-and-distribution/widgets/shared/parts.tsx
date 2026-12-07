import { monthLabel, pkr } from "./format";

/**
 * The widget library (step 19): small parts with the same props everywhere, drawn with plain HTML, CSS and SVG
 * (no chart library, so each widget file stays small). All colours come from the host's theme variables, so
 * the parts match Claude and ChatGPT, light and dark. Nothing here writes HTML from data: text is always a React
 * child, which React escapes.
 */
export type Format = "count" | "money";
export const show = (value: number, format: Format) => (format === "money" ? pkr(value) : new Intl.NumberFormat("en-PK").format(value));

/** One headline number. */
export function KpiCard({ label, value, format }: { label: string; value: number; format: Format }) {
  return (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className="value">{show(value, format)}</div>
    </div>
  );
}

export function KpiRow({ cards }: { cards: { label: string; value: number; format: Format }[] }) {
  return (
    <div className="kpis">
      {cards.map((c) => (
        <KpiCard key={c.label} {...c} />
      ))}
    </div>
  );
}

/** Horizontal bars, one row for each item. */
export function BarList({ rows, format }: { rows: { label: string; value: number; note?: string | null }[]; format: Format }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="muted">Nothing to show for this period.</p>;
  return (
    <div>
      {rows.map((r) => (
        <div key={r.label} className="bar-row">
          <div className="bar-label" title={r.note ? `${r.label} (${r.note})` : r.label}>
            {r.label}
          </div>
          <div className="bar-track">
            <div role="img" aria-label={`${r.label}: ${show(r.value, format)}`} className="bar-fill" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
          <div className="bar-value muted">{show(r.value, format)}</div>
        </div>
      ))}
    </div>
  );
}

/** A table whose columns and rows come from the tool. Numbers are right-aligned; money columns are named `total` or `revenue`. */
export function DataTable({ columns, rows }: { columns: string[]; rows: Record<string, string | number | null>[] }) {
  const isNum = (c: string) => rows.some((r) => typeof r[c] === "number");
  const cell = (c: string, v: string | number | null) => (v === null ? "" : typeof v === "number" ? (/total|revenue|amount|price/.test(c) ? pkr(v) : String(v)) : v);
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} className={isNum(c) ? "num" : undefined}>
                {c.replace(/_/g, " ")}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c} className={isNum(c) ? "num" : undefined}>
                  {cell(c, r[c] ?? null)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A line chart of monthly values; an optional dashed continuation is the estimate. */
export function TrendChart({ points, estimate = [] }: { points: { label: string; value: number }[]; estimate?: { label: string; value: number }[] }) {
  const all = [...points, ...estimate];
  if (points.length === 0) return <p className="muted">Nothing to show for this period.</p>;
  const W = 520, H = 160, L = 8, R = 8, T = 10, B = 22;
  const max = Math.max(1, ...all.map((p) => p.value));
  const x = (i: number) => L + (all.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (all.length - 1));
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const path = (list: { value: number }[], offset: number) => list.map((p, i) => `${i === 0 ? "M" : "L"}${x(i + offset).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const join = estimate.length ? `M${x(points.length - 1).toFixed(1)},${y(points[points.length - 1]!.value).toFixed(1)} ` + estimate.map((p, i) => `L${x(points.length + i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ") : "";
  const step = Math.max(1, Math.ceil(all.length / 6));
  return (
    <svg className="trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Line chart, ${points.length} months${estimate.length ? " and an estimate" : ""}. Highest ${pkr(max)}.`}>
      <line className="axis" x1={L} x2={W - R} y1={H - B} y2={H - B} />
      <path className="line" d={path(points, 0)} />
      {join && <path className="est" d={join} />}
      {points.map((p, i) => (
        <circle key={p.label} className="dot" cx={x(i)} cy={y(p.value)} r={2.5}>
          <title>{`${monthLabel(p.label)}: ${pkr(p.value)}`}</title>
        </circle>
      ))}
      {estimate.map((p, i) => (
        <circle key={p.label} className="dot" cx={x(points.length + i)} cy={y(p.value)} r={2.5} opacity={0.6}>
          <title>{`${monthLabel(p.label)} (estimate): ${pkr(p.value)}`}</title>
        </circle>
      ))}
      {all.map((p, i) =>
        i % step === 0 ? (
          <text key={p.label} x={x(i)} y={H - 6} textAnchor="middle">
            {monthLabel(p.label)}
          </text>
        ) : null,
      )}
    </svg>
  );
}

/** A titled box that holds one part of a dashboard. */
export function Panel({ title, badge, children }: { title: string; badge?: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <h3>
        {title}
        {badge && <span className="badge">{badge}</span>}
      </h3>
      {children}
    </section>
  );
}
