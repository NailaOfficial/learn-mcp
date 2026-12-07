import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";
import type { CompanyUsage } from "./usage";

/**
 * UserState: one Durable Object per signed-in user (step 11). It keeps two
 * small things that must be exact, not "about right":
 *   - the user's draft order, built over several tool calls;
 *   - a count of the write-tool calls the user made in the last minute.
 *
 * Why a Durable Object: every request for the same name reaches the same
 * object, and an object handles one request at a time. The methods below
 * never wait between reading and writing (no await inside them), so two calls
 * that arrive at the same moment are counted one after the other, never both
 * on the same number. Workers KV can't promise that (it can be a minute behind),
 * and Neon is the wrong place for short-lived drafts and counters.
 *
 * The object is named from the verified company and user (tenantObjectName),
 * never from tool input, so one user can never reach another user's draft.
 * The state is in SQLite storage, so it survives restarts and being evicted.
 */

/** At most this many write-tool calls per user in any 60 seconds. */
export const WRITE_LIMIT = 20;
export const WINDOW_MS = 60_000;
/** Step 16: reads are cheap but not free (a loop could hammer the database), so each person gets 120 a minute. */
export const READ_LIMIT = 120;
/** A draft nobody touched for this long is cleared by an alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_LINES = 20;
export const MAX_QUANTITY = 10_000;

export type DraftLine = { product: string; quantity: number };
export type Draft = {
  draftId: string;
  customer: string | null;
  items: DraftLine[];
  status: "editing" | "submitting";
  updatedAt: string;
  expiresAt: string;
};
export type Limited = { ok: false; reason: "rate_limited"; retryAfterSeconds: number; limit: number };
export type Refused = { ok: false; reason: "invalid"; message: string };
export type Slot = { ok: true; remaining: number } | Limited;
export type DraftResult = { ok: true; draft: Draft } | Limited | Refused;

type DraftRow = { draft_id: string; customer: string | null; status: "editing" | "submitting"; updated_at: number };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Runs once each time the object wakes up, before any request is handled.
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS calls (at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS reads (at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS draft (
          k          INTEGER PRIMARY KEY CHECK (k = 1),
          draft_id   TEXT NOT NULL,
          customer   TEXT,
          status     TEXT NOT NULL DEFAULT 'editing',
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS draft_items (
          product_key TEXT PRIMARY KEY,
          product     TEXT NOT NULL,
          quantity    INTEGER NOT NULL
        );
      `);
    });
  }

  // ------------------------------------------------------------ rate limit

  /**
   * Counts one write-tool call, or says when to try again. A sliding window:
   * the 21st call inside any 60 seconds is refused. Every write tool calls
   * this first. (This method is also the unit of the exactness: it has no
   * await, so it can't be interleaved with another call.)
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

  // ----------------------------------------------------------------- draft

  /** The current draft, or null. Reading is free: it does not use a slot. */
  view(): Draft | null {
    return this.read();
  }

  /** Adds products to the draft (quantities add up), sets the customer, or removes products. */
  edit(change: { customer?: string; items?: DraftLine[]; remove?: string[] }): DraftResult {
    const slot = this.takeSlot();
    if (!slot.ok) return slot;
    const sql = this.ctx.storage.sql;
    const now = Date.now();

    const current = this.rowOrNull();
    if (current?.status === "submitting") {
      return refuse("This draft is being submitted. Call submit_draft again to finish it, or clear_draft to throw it away. It can't be edited in between.");
    }

    // Work out the result first, so a refused change leaves the draft untouched.
    const lines = new Map<string, DraftLine>();
    for (const r of sql.exec<{ product_key: string; product: string; quantity: number }>("SELECT product_key, product, quantity FROM draft_items ORDER BY rowid")) {
      lines.set(r.product_key, { product: r.product, quantity: r.quantity });
    }
    for (const name of change.remove ?? []) {
      if (!lines.delete(key(name))) return refuse(`"${name}" is not in the draft, so it can't be removed. Call view_draft to see what is in it.`);
    }
    for (const item of change.items ?? []) {
      const k = key(item.product);
      const have = lines.get(k);
      const quantity = (have?.quantity ?? 0) + item.quantity;
      if (quantity > MAX_QUANTITY) return refuse(`"${item.product}" would have ${quantity} units. The most for one product is ${MAX_QUANTITY}.`);
      lines.set(k, { product: have?.product ?? item.product, quantity });
    }
    if (lines.size > MAX_LINES) return refuse(`The draft would have ${lines.size} products. An order can have at most ${MAX_LINES}.`);

    const draftId = current?.draft_id ?? crypto.randomUUID();
    const customer = change.customer ?? current?.customer ?? null;
    sql.exec(
      `INSERT INTO draft (k, draft_id, customer, status, updated_at) VALUES (1, ?, ?, 'editing', ?)
       ON CONFLICT (k) DO UPDATE SET customer = excluded.customer, updated_at = excluded.updated_at`,
      draftId,
      customer,
      now,
    );
    sql.exec("DELETE FROM draft_items");
    for (const [k, l] of lines) sql.exec("INSERT INTO draft_items (product_key, product, quantity) VALUES (?, ?, ?)", k, l.product, l.quantity);

    // Forget the draft a day after the last change (the alarm replaces any older one).
    void this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft: this.read()! };
  }

  /** Throws the draft away (also after a submit that already saved the order). */
  clear(): { ok: true; cleared: boolean } | Limited {
    const slot = this.takeSlot();
    if (!slot.ok) return slot;
    const had = this.rowOrNull() !== null;
    this.wipeDraft();
    return { ok: true, cleared: had };
  }

  /**
   * Step one of a submit: check the draft is complete and lock it, so it can't
   * change while the order is being saved. Returns the draft and its ID; the
   * ID is the order's request reference in Neon, which is what makes a retry safe.
   * A second call while locked returns the same draft (that is the retry).
   */
  beginSubmit(): DraftResult {
    const slot = this.takeSlot();
    if (!slot.ok) return slot;
    const row = this.rowOrNull();
    if (!row) return refuse("There is no draft to submit. Use add_to_draft to start one.");
    const draft = this.read()!;
    if (!draft.customer) return refuse("The draft has no customer yet. Call add_to_draft with the customer's name, then submit.");
    if (draft.items.length === 0) return refuse("The draft has no products yet. Call add_to_draft with at least one product, then submit.");
    this.ctx.storage.sql.exec("UPDATE draft SET status = 'submitting' WHERE k = 1");
    return { ok: true, draft: { ...draft, status: "submitting" } };
  }

  /** Step two: the order is saved in Neon, so the draft can go. Only if it is still that draft. */
  finishSubmit(draftId: string): { cleared: boolean } {
    const row = this.rowOrNull();
    if (!row || row.draft_id !== draftId) return { cleared: false };
    this.wipeDraft();
    return { cleared: true };
  }

  /** Step two, the other way: the order could not be saved (a wrong name, say), so open the draft for edits again. */
  reopen(draftId: string): void {
    this.ctx.storage.sql.exec("UPDATE draft SET status = 'editing' WHERE k = 1 AND draft_id = ?", draftId);
  }

  // ----------------------------------------------------------------- alarm

  /**
   * The alarm: runs about a day after the last change to the draft. If the
   * draft really is untouched for a day it is cleared; if it was changed
   * after the alarm was set (it was set again then) nothing happens. With no
   * draft and no recent calls, the object has nothing left to do: it is
   * evicted from memory and costs nothing until the user's next call.
   */
  override async alarm(): Promise<void> {
    const row = this.rowOrNull();
    if (row && Date.now() - row.updated_at >= DRAFT_TTL_MS) this.wipeDraft();
    else if (row) await this.ctx.storage.setAlarm(row.updated_at + DRAFT_TTL_MS);
    this.ctx.storage.sql.exec("DELETE FROM calls WHERE at <= ?", Date.now() - WINDOW_MS);
  }

  // --------------------------------------------------------------- helpers

  private rowOrNull(): DraftRow | null {
    return this.ctx.storage.sql.exec<DraftRow>("SELECT draft_id, customer, status, updated_at FROM draft WHERE k = 1").toArray()[0] ?? null;
  }

  private read(): Draft | null {
    const row = this.rowOrNull();
    if (!row) return null;
    const items = this.ctx.storage.sql
      .exec<DraftLine>("SELECT product, quantity FROM draft_items ORDER BY rowid")
      .toArray();
    return {
      draftId: row.draft_id,
      customer: row.customer,
      items,
      status: row.status,
      updatedAt: new Date(row.updated_at).toISOString(),
      expiresAt: new Date(row.updated_at + DRAFT_TTL_MS).toISOString(),
    };
  }

  private wipeDraft(): void {
    this.ctx.storage.sql.exec("DELETE FROM draft_items");
    this.ctx.storage.sql.exec("DELETE FROM draft");
    void this.ctx.storage.deleteAlarm();
  }
}

const key = (product: string) => product.trim().toLowerCase();
const refuse = (message: string): Refused => ({ ok: false, reason: "invalid", message });

/**
 * This user's object. The name is built from the verified company and user
 * (org:<orgId>:user:<userId>), so it never comes from tool input and two
 * companies can never share an object, even if their user IDs were the same.
 */
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName(ctx)));
}

/**
 * Step 20: this company's usage counter (src/usage.ts). Here, next to userState, because this is the one place that names
 * Durable Objects (architecture rule R3): the name is org:<orgId>, built from the verified company, never from tool input.
 */
export function companyUsage(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<CompanyUsage> {
  const ns = (env as unknown as { COMPANY_USAGE: DurableObjectNamespace<CompanyUsage> }).COMPANY_USAGE;
  return ns.get(ns.idFromName(tenantObjectName(ctx, "company")));
}
