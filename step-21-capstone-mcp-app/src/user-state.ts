import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

/**
 * UserState: one Durable Object per signed-in user. It keeps two counters that must be exact,
 * not "about right": the write-tool calls and the read-tool calls the user made in the last minute.
 *
 * Why a Durable Object (the capstone's first extra, see NOTES.md): every request for the same name
 * reaches the same object, and an object handles one request at a time. The methods below never
 * wait between reading and writing (no await inside them), so two calls that arrive at the same
 * moment are counted one after the other, never both on the same number. Workers KV can't promise
 * that (it can be a minute behind), and Neon is the wrong place for a counter that changes on every call.
 *
 * The object is named from the verified company and user (tenantObjectName), never from tool
 * input, so one user can never use or reach another user's counter. The state is in SQLite
 * storage, so it survives restarts and being evicted.
 */

/** At most this many write-tool calls per user in any 60 seconds. */
export const WRITE_LIMIT = 20;
export const WINDOW_MS = 60_000;
/** Reads are cheap but not free (a loop could hammer the database), so each person gets 120 a minute. */
export const READ_LIMIT = 120;

export type Limited = { ok: false; reason: "rate_limited"; retryAfterSeconds: number; limit: number };
export type Slot = { ok: true; remaining: number } | Limited;

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Runs once each time the object wakes up, before any request is handled.
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS calls (at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS reads (at INTEGER NOT NULL);
      `);
    });
  }

  /**
   * Counts one write-tool call, or says when to try again. A sliding window: the 21st call inside
   * any 60 seconds is refused. Every write tool calls this first.
   */
  takeSlot(): Slot {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("DELETE FROM calls WHERE at <= ?", now - WINDOW_MS);
    const [row] = sql.exec<{ n: number; oldest: number | null }>("SELECT count(*) AS n, min(at) AS oldest FROM calls").toArray();
    const used = row?.n ?? 0;
    if (used >= WRITE_LIMIT) {
      const wait = Math.max(1, Math.ceil(((row?.oldest ?? now) + WINDOW_MS - now) / 1000));
      return { ok: false, reason: "rate_limited", retryAfterSeconds: wait, limit: WRITE_LIMIT };
    }
    sql.exec("INSERT INTO calls (at) VALUES (?)", now);
    return { ok: true, remaining: WRITE_LIMIT - used - 1 };
  }

  /** Like takeSlot, for read tools: its own counter, so reading never uses up the write allowance. */
  takeReadSlot(): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("DELETE FROM reads WHERE at <= ?", now - WINDOW_MS);
    const [row] = sql.exec<{ n: number; oldest: number | null }>("SELECT count(*) AS n, min(at) AS oldest FROM reads").toArray();
    if ((row?.n ?? 0) >= READ_LIMIT) return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(((row?.oldest ?? now) + WINDOW_MS - now) / 1000)) };
    sql.exec("INSERT INTO reads (at) VALUES (?)", now);
    return { ok: true };
  }
}

/**
 * This user's object. The name is built from the verified company and user (org:<orgId>:user:<userId>),
 * so it never comes from tool input and two companies can never share an object, even if their user
 * IDs were the same. This is the one place that names Durable Objects (architecture rule R3).
 */
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName(ctx)));
}
