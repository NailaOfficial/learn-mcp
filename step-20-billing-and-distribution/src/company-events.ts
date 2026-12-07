import { DurableObject } from "cloudflare:workers";
import type { EventName } from "./events";

/**
 * CompanyEvents: one Durable Object per COMPANY (named org:<orgId> by tenantObjectName(ctx, "company")),
 * holding that company's webhook subscriptions.
 *
 * Why one per company and not one per user (the choice step 15 asks you to explain):
 *   - A company-wide event such as sales.threshold_reached must reach every subscribed person.
 *     With one object per user the sender would have to find every user's object first; with one
 *     per company it reads one list.
 *   - The price: this object holds every member's subscriptions, so it is a single place that
 *     must never mix two companies up. It cannot: the name comes from the verified company ID,
 *     never from tool input, so a company only ever reaches its own object.
 *   - A user's own draft and rate-limit counter stay in their UserState object (step 11): those
 *     are private to the person and must not sit in a list the whole company's code walks.
 *
 * Subscriptions are keyed by (principal, url, name) as the MCP Events spec says. A subscription
 * expires after its TTL unless the client subscribes again with the same key (a refresh).
 * The webhook secret is stored here and never returned or logged.
 */

export const MAX_PER_USER = 5;
export const MAX_PER_COMPANY = 50;
export const DEFAULT_TTL_MS = 60 * 60 * 1000;
export const MIN_TTL_MS = 60 * 1000;
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** After this many deliveries in a row fail, the subscription is dropped and the client must subscribe again. */
export const MAX_FAILURES = 8;

export type SubscribeInput = { id: string; principal: string; name: EventName; url: string; secret: string; cursor: number; ttlMs: number | null | undefined };
export type SubscribeResult =
  | { ok: true; id: string; refreshBefore: string | null; cursor: number; refreshed: boolean }
  | { ok: false; reason: "user_limit" | "company_limit" };
export type Subscription = {
  id: string;
  principal: string;
  name: EventName;
  url: string;
  secret: string;
  cursor: number;
  expiresAt: number | null;
  failures: number;
  lastDeliveryAt: number | null;
  lastError: string | null;
};

type Row = {
  id: string; principal: string; name: EventName; url: string; secret: string; cursor: number;
  expires_at: number | null; failures: number; last_delivery_at: number | null; last_error: string | null;
};
const toSub = (r: Row): Subscription => ({
  id: r.id, principal: r.principal, name: r.name, url: r.url, secret: r.secret, cursor: r.cursor,
  expiresAt: r.expires_at, failures: r.failures, lastDeliveryAt: r.last_delivery_at, lastError: r.last_error,
});

export const clampTtl = (ttlMs: number | null | undefined): number | null =>
  ttlMs === null ? null : Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, ttlMs ?? DEFAULT_TTL_MS));

export class CompanyEvents extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS subs (
          id               TEXT PRIMARY KEY,
          principal        TEXT NOT NULL,
          name             TEXT NOT NULL,
          url              TEXT NOT NULL,
          secret           TEXT NOT NULL,
          cursor           INTEGER NOT NULL,
          expires_at       INTEGER,
          failures         INTEGER NOT NULL DEFAULT 0,
          last_delivery_at INTEGER,
          last_error       TEXT,
          created_at       INTEGER NOT NULL,
          UNIQUE (principal, url, name)
        );
      `);
    });
  }

  private purgeExpired(now: number): void {
    this.ctx.storage.sql.exec("DELETE FROM subs WHERE expires_at IS NOT NULL AND expires_at <= ?", now);
  }

  /**
   * Adds a subscription, or refreshes the one with the same (principal, url, name): a refresh
   * keeps the cursor, so the client loses nothing, and re-grants the TTL. No await in here, so
   * two subscribe calls at the same moment are handled one after the other.
   */
  subscribe(input: SubscribeInput): SubscribeResult {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    this.purgeExpired(now);
    const ttl = clampTtl(input.ttlMs);
    const expiresAt = ttl === null ? null : now + ttl;
    const refreshBefore = expiresAt === null ? null : new Date(expiresAt).toISOString();

    const existing = sql.exec<Row>("SELECT * FROM subs WHERE principal = ? AND url = ? AND name = ?", input.principal, input.url, input.name).toArray()[0];
    if (existing) {
      sql.exec("UPDATE subs SET secret = ?, expires_at = ?, failures = 0, last_error = NULL WHERE id = ?", input.secret, expiresAt, existing.id);
      return { ok: true, id: existing.id, refreshBefore, cursor: existing.cursor, refreshed: true };
    }
    const mine = sql.exec<{ n: number }>("SELECT count(*) AS n FROM subs WHERE principal = ?", input.principal).one().n;
    if (mine >= MAX_PER_USER) return { ok: false, reason: "user_limit" };
    const all = sql.exec<{ n: number }>("SELECT count(*) AS n FROM subs").one().n;
    if (all >= MAX_PER_COMPANY) return { ok: false, reason: "company_limit" };

    sql.exec(
      "INSERT INTO subs (id, principal, name, url, secret, cursor, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      input.id, input.principal, input.name, input.url, input.secret, input.cursor, expiresAt, now,
    );
    return { ok: true, id: input.id, refreshBefore, cursor: input.cursor, refreshed: false };
  }

  /**
   * Asked BEFORE the server calls the client's URL to verify it: would this subscription be a refresh, a new one,
   * or refused for a limit? So a person at the limit cannot make the server send verification requests anywhere.
   */
  precheck(principal: string, url: string, name: EventName): "refresh" | "new" | "user_limit" | "company_limit" {
    const sql = this.ctx.storage.sql;
    this.purgeExpired(Date.now());
    if (sql.exec("SELECT 1 FROM subs WHERE principal = ? AND url = ? AND name = ?", principal, url, name).toArray().length > 0) return "refresh";
    if (sql.exec<{ n: number }>("SELECT count(*) AS n FROM subs WHERE principal = ?", principal).one().n >= MAX_PER_USER) return "user_limit";
    if (sql.exec<{ n: number }>("SELECT count(*) AS n FROM subs").one().n >= MAX_PER_COMPANY) return "company_limit";
    return "new";
  }

  /** Removes one subscription. Only the principal who made it can remove it (the key includes the principal). */
  unsubscribe(principal: string, url: string, name: EventName): boolean {
    const cursor = this.ctx.storage.sql.exec("DELETE FROM subs WHERE principal = ? AND url = ? AND name = ?", principal, url, name);
    return cursor.rowsWritten > 0;
  }

  /** The live subscriptions, for delivery. */
  active(): Subscription[] {
    const now = Date.now();
    this.purgeExpired(now);
    return this.ctx.storage.sql.exec<Row>("SELECT * FROM subs ORDER BY created_at, id").toArray().map(toSub);
  }

  /** A person's own subscriptions, without secrets. */
  mine(principal: string): Omit<Subscription, "secret">[] {
    this.purgeExpired(Date.now());
    return this.ctx.storage.sql
      .exec<Row>("SELECT * FROM subs WHERE principal = ? ORDER BY created_at, id", principal)
      .toArray()
      .map((r) => {
        const { secret: _hidden, ...rest } = toSub(r);
        return rest;
      });
  }

  /** Records that every event up to `cursor` reached the subscriber. The cursor only moves forward. */
  delivered(id: string, cursor: number): void {
    this.ctx.storage.sql.exec(
      "UPDATE subs SET cursor = max(cursor, ?), failures = 0, last_error = NULL, last_delivery_at = ? WHERE id = ?",
      cursor, Date.now(), id,
    );
  }

  /** A delivery failed. Returns true when the subscription was dropped because it failed too many times in a row. */
  failed(id: string, reason: string): boolean {
    const sql = this.ctx.storage.sql;
    sql.exec("UPDATE subs SET failures = failures + 1, last_error = ? WHERE id = ?", reason.slice(0, 80), id);
    const row = sql.exec<{ failures: number }>("SELECT failures FROM subs WHERE id = ?", id).toArray()[0];
    if (row && row.failures >= MAX_FAILURES) {
      sql.exec("DELETE FROM subs WHERE id = ?", id);
      return true;
    }
    return false;
  }

  /** Drops a subscription: the person lost the right to it (removed, or no longer allowed this event). */
  terminate(id: string): void {
    this.ctx.storage.sql.exec("DELETE FROM subs WHERE id = ?", id);
  }
}
