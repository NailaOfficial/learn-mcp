import { DurableObject } from "cloudflare:workers";

/**
 * CompanyUsage: one Durable Object per company (step 20), named org:<orgId> from the verified company, never
 * from tool input. It counts the "units" the company has used this month, so a plan limit is exact.
 *
 * Why a Durable Object and not Neon or KV: twenty tool calls can arrive in the same instant. An object handles
 * one request at a time and `take` has no await, so two calls are counted one after the other and can never
 * both read the same number and both pass. Workers KV can be a minute behind, and a read-then-write in Neon
 * would need a lock. (The same reason as the per-user write limit in step 11.)
 *
 * The plan's limit is passed in by the caller, read from Neon for every call, so this object holds no copy of
 * the plan that could go stale: a downgrade or a cancellation applies on the very next call.
 */

export type Take = { ok: true; used: number; limit: number } | { ok: false; used: number; limit: number };

/** "2026-12": the calendar month in UTC. A new month starts at a new row, so usage resets by itself. */
export function periodOf(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The first moment of next month (UTC), for "your allowance resets on ...". */
export function nextPeriodStart(date: Date = new Date()): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS usage (period TEXT PRIMARY KEY, units INTEGER NOT NULL)");
    });
  }

  /** Uses `units` of this month's allowance, or refuses and uses nothing. No await: calls are counted one at a time. */
  take(period: string, limit: number, units: number): Take {
    const sql = this.ctx.storage.sql;
    const [row] = sql.exec<{ units: number }>("SELECT units FROM usage WHERE period = ?", period).toArray();
    const used = row?.units ?? 0;
    if (used + units > limit) return { ok: false, used, limit };
    sql.exec("INSERT INTO usage (period, units) VALUES (?, ?) ON CONFLICT (period) DO UPDATE SET units = units + excluded.units", period, units);
    // Keep three months of history, drop the rest.
    sql.exec("DELETE FROM usage WHERE period < (SELECT period FROM usage ORDER BY period DESC LIMIT 1 OFFSET 2)");
    return { ok: true, used: used + units, limit };
  }

  /** Reading usage is free: it never uses allowance. */
  peek(period: string): number {
    const [row] = this.ctx.storage.sql.exec<{ units: number }>("SELECT units FROM usage WHERE period = ?", period).toArray();
    return row?.units ?? 0;
  }
}
