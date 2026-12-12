import { env } from "cloudflare:workers";
import { getDb, pgCode } from "./db";
import { periodOf, nextPeriodStart, type Take } from "./usage";
import { companyUsage } from "./user-state";
import type { TenantContext } from "./tenant";
import { writeBillingChange } from "./billing-write";

/**
 * Plans, limits and Stripe (step 20). Three rules this file keeps:
 *
 *  1. The server decides. The plan check runs at the start of every tool call (src/server.ts), using the plan
 *     stored in Neon. No model, widget or link can raise a limit.
 *  2. Payment happens on Stripe's own page, reached by a link. The server never sees a card, and a plan changes
 *     ONLY when Stripe's signed webhook says the payment happened.
 *  3. The webhook trusts nothing it is sent except Stripe's signature. The company comes from the Checkout
 *     session ID we recorded when WE created the session, never from metadata or anything a client sent.
 *
 * Billing is Stockroom's own data, so it always lives in the shared database (even for a company that has a dedicated one).
 */

export type PlanCode = "free" | "team" | "business";
export type Plan = { code: PlanCode; name: string; monthlyUnits: number; priceUsdCents: number; backgroundJobs: boolean; lookupKey: string | null };
export type CompanyPlan = { plan: Plan; status: "free" | "active" | "past_due" | "canceled" };

/** Tools that never use allowance, so a company over its limit can still see why and fix it. */
export const UNMETERED_TOOLS = new Set(["get_my_plan", "upgrade_plan", "list_my_companies"]);

/** One unit per tool call. A report costs more (see reportUnits), because it reads a lot. */
export const UNITS_PER_CALL = 1;
/** A report costs 25 units for each month it covers: a year-long report is 300 units. */
export const UNITS_PER_REPORT_MONTH = 25;
/** Ask first when one action would use at least this share of the monthly limit (a year-long report on the Team plan is exactly 10%). */
export const CONFIRM_SHARE = 0.1;

export const reportUnits = (months: number): number => Math.max(1, Math.round(months)) * UNITS_PER_REPORT_MONTH;

const billingDb = () => getDb("HYPERDRIVE");
const showUpgrade = (): boolean => (env as unknown as { SHOW_UPGRADE?: string }).SHOW_UPGRADE !== "false";
export const upgradesVisible = showUpgrade;

type PlanRow = { code: PlanCode; name: string; monthly_units: number; price_usd_cents: number; background_jobs: boolean; lookup_key: string | null; status: CompanyPlan["status"] };
const toPlan = (r: PlanRow): CompanyPlan => ({
  status: r.status,
  plan: { code: r.code, name: r.name, monthlyUnits: r.monthly_units, priceUsdCents: r.price_usd_cents, backgroundJobs: r.background_jobs, lookupKey: r.lookup_key },
});

/** The company's current plan, read from Neon every time (no cache), so a change applies on the next call. */
export async function getCompanyPlan(orgId: string): Promise<CompanyPlan> {
  const [row] = await billingDb().forTenant(orgId, "read", (tx) =>
    tx.query<PlanRow & Record<string, unknown>>(
      `SELECT p.code, p.name, p.monthly_units, p.price_usd_cents, p.background_jobs, p.lookup_key,
              coalesce((SELECT status FROM company_billing WHERE org_id = $1), 'free') AS status
       FROM plans p WHERE p.code = coalesce((SELECT plan_code FROM company_billing WHERE org_id = $1), 'free')`,
      [orgId],
    ),
  );
  if (!row) throw new Error("plans table is empty");
  return toPlan(row);
}

export async function listPlans(): Promise<Plan[]> {
  const rows = await billingDb().forTenant("plans-list", "read", (tx) =>
    tx.query<PlanRow & Record<string, unknown>>("SELECT code, name, monthly_units, price_usd_cents, background_jobs, lookup_key, 'free' AS status FROM plans ORDER BY price_usd_cents"),
  );
  return rows.map((r) => toPlan(r).plan);
}

/** Does this company's plan include background reports and imports? Read again by the queue consumer and the Workflow before they act. */
export async function planAllowsJobs(orgId: string): Promise<boolean> {
  return (await getCompanyPlan(orgId)).plan.backgroundJobs;
}

/** The next plan up, or null on the top plan. */
export function nextPlan(code: PlanCode): Exclude<PlanCode, "free"> | null {
  return code === "free" ? "team" : code === "team" ? "business" : null;
}

// ------------------------------------------------------------------------------ metering

export type Metered =
  | { ok: true; used: number; limit: number; plan: CompanyPlan }
  | { ok: false; reason: "limit"; used: number; limit: number; plan: CompanyPlan; needed: number }
  | { ok: false; reason: "unavailable" };

/** Uses `units` of this month's allowance for the verified company. Exact even for simultaneous calls (src/usage.ts). */
export async function meter(who: Pick<TenantContext, "orgId" | "userId">, units: number, known?: CompanyPlan): Promise<Metered> {
  let plan: CompanyPlan;
  try {
    plan = known ?? (await getCompanyPlan(who.orgId));
  } catch (error) {
    // Fail closed: if we can't tell what the company has paid for, we don't give the work away.
    console.error("plan lookup failed", { orgId: who.orgId, code: pgCode(error) });
    return { ok: false, reason: "unavailable" };
  }
  const take: Take = await companyUsage(who).take(periodOf(), plan.plan.monthlyUnits, units);
  return take.ok ? { ok: true, used: take.used, limit: take.limit, plan } : { ok: false, reason: "limit", used: take.used, limit: take.limit, plan, needed: units };
}

export async function usageThisMonth(who: Pick<TenantContext, "orgId" | "userId">): Promise<number> {
  return companyUsage(who).peek(periodOf());
}

/** The words a limit message uses. `link` is an upgrade URL for an admin, or null. */
export function limitMessage(m: Extract<Metered, { reason: "limit" }>, role: "admin" | "member", link: string | null): string {
  const { plan } = m.plan;
  const head = `Plan limit reached: your company's ${plan.name} plan allows ${m.limit} units a month and ${m.used} are used${m.needed > 1 ? `; this action needs ${m.needed}` : ""}. Nothing was done. The allowance starts again on ${nextPeriodStart()}.`;
  const up = nextPlan(plan.code);
  if (!showUpgrade()) return `${head} Ask your company admin about the plan.`;
  if (!up) return `${head} This is the top plan; contact Stockroom for a larger allowance.`;
  if (role !== "admin") return `${head} Only a company admin can upgrade. Ask an admin, who can use the upgrade_plan tool.`;
  return link
    ? `${head} To upgrade to ${up}, the admin opens this page (it opens outside the chat; the plan changes only after Stripe confirms the payment): ${link}`
    : `${head} To upgrade, ask for the upgrade_plan tool: it gives a payment link that opens outside the chat.`;
}

/** Imports cost one unit for every ten lines (at least one). */
export const importUnits = (rows: number): number => Math.max(1, Math.ceil(rows / 10));

/** Why this company's plan can't run background work at all, or null if it can. Checked BEFORE asking the user to confirm. */
export async function jobsPlanMessage(who: Pick<TenantContext, "orgId" | "role">): Promise<string | null> {
  let plan: CompanyPlan;
  try {
    plan = await getCompanyPlan(who.orgId);
  } catch {
    return "Your company's plan can't be checked just now, so nothing was done. Try again in a moment.";
  }
  if (plan.plan.backgroundJobs) return null;
  const hint = !showUpgrade() ? "Ask your company admin about the plan." : who.role === "admin" ? "To upgrade, use the upgrade_plan tool: it gives a payment link that opens outside the chat." : "Only a company admin can upgrade; ask an admin.";
  return `Your company's ${plan.plan.name} plan doesn't include reports and bulk imports, which run in the background. Nothing was done. ${hint}`;
}

/**
 * The gate for background work, right before it starts: the plan must include it, and `units` must fit in this month's
 * allowance (they are used up here, exactly). Returns the message to show, or null when the work may go ahead.
 */
export async function jobsGate(who: Pick<TenantContext, "orgId" | "userId" | "role">, units: number): Promise<string | null> {
  const no = await jobsPlanMessage(who);
  if (no) return no;
  const m = await meter(who, units);
  if (m.ok) return null;
  return m.reason === "limit" ? limitMessage(m, who.role, null) : "Your company's plan can't be checked just now, so nothing was done. Try again in a moment.";
}

// -------------------------------------------------------------------------------- Stripe

/** Anything that goes wrong talking to Stripe or reading its key. The tools turn it into one plain message. */
export class StripeProblem extends Error {}

const STRIPE = "https://api.stripe.com/v1";

function stripeKey(): string {
  const key = (env as unknown as { STRIPE_SECRET_KEY?: string }).STRIPE_SECRET_KEY;
  if (!key) throw new StripeProblem("STRIPE_SECRET_KEY is not set");
  // Test mode only in this bootcamp. A live key here would charge real cards.
  if (!key.startsWith("sk_test_") && !key.startsWith("rk_test_")) throw new StripeProblem("STRIPE_SECRET_KEY must be a test-mode key (sk_test_...)");
  return key;
}

async function stripeCall<T>(method: "GET" | "POST", path: string, form?: Record<string, string>): Promise<T> {
  const res = await fetch(`${STRIPE}/${path}`, {
    method,
    headers: { authorization: `Bearer ${stripeKey()}`, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const body = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok) throw new StripeProblem(`Stripe said no (${res.status}): ${body.error?.message ?? "unknown error"}`);
  return body;
}

export type CheckoutLink = { url: string; sessionId: string; plan: PlanCode };

/**
 * A Stripe Checkout link for the signed-in company, for an admin only (the caller checks the role).
 * The session ID is recorded against THIS company in Neon, so the webhook can find the company without trusting anything Stripe or a client sends back.
 */
export async function createCheckoutLink(who: Pick<TenantContext, "orgId" | "userId">, planCode: Exclude<PlanCode, "free">): Promise<CheckoutLink> {
  const plans = await listPlans();
  const plan = plans.find((p) => p.code === planCode);
  if (!plan?.lookupKey) throw new StripeProblem("that plan has no Stripe price");
  const prices = await stripeCall<{ data: { id: string }[] }>("GET", `prices?lookup_keys[]=${encodeURIComponent(plan.lookupKey)}&active=true&limit=1`);
  const price = prices.data[0];
  if (!price) throw new StripeProblem(`No Stripe price with lookup key ${plan.lookupKey}. Run npm run stripe:setup once.`);
  const base = (env as unknown as { BASE_URL: string }).BASE_URL;
  const session = await stripeCall<{ id: string; url: string }>("POST", "checkout/sessions", {
    mode: "subscription",
    "line_items[0][price]": price.id,
    "line_items[0][quantity]": "1",
    success_url: `${base}/billing/success`,
    cancel_url: `${base}/billing/cancel`,
  });
  await billingDb().forTenant(who.orgId, "write", (tx) => tx.query("SELECT billing_register_ref($1, 'checkout', $2, $3)", [session.id, planCode, who.userId]));
  return { url: session.url, sessionId: session.id, plan: planCode };
}

/**
 * Checks Stripe's signature: header "t=<unix seconds>,v1=<hex hmac>" where the HMAC-SHA256 is over "<t>.<raw body>" with the
 * webhook secret. Rejects a timestamp more than 5 minutes off (replay) and compares in constant time.
 */
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = 300): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
  if (!t || !/^\d+$/.test(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - Number(t)) > toleranceSeconds) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${rawBody}`)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.some((s) => s.length === expected.length && timingSafeEqual(s, expected));
}

function timingSafeEqual(a: string, b: string): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type StripeEvent = { id: string; type: string; created: number; data: { object: Record<string, unknown> } };
export type EventResult = "applied" | "duplicate" | "ignored_old" | "ignored_type" | "unknown_company";

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * Applies one verified Stripe event. Returns what happened. Safe to call twice with the same event, and with events out of order:
 *  - the company is found from the stored session or subscription ID through ONE narrow lookup (billing_company_for_ref);
 *  - the tenant is then set with the same helper as every other write (forTenant), so row-level security applies;
 *  - the event ID is stored first, so a repeat changes nothing; an event older than the change already applied is recorded and ignored.
 */
export async function applyStripeEvent(event: StripeEvent): Promise<EventResult> {
  const obj = event.data.object;
  let ref: string | null;
  switch (event.type) {
    case "checkout.session.completed":
      ref = str(obj.id);
      break;
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      ref = str(obj.id);
      break;
    default:
      return "ignored_type";
  }
  if (!ref) return "ignored_type";
  const db = billingDb();
  // The webhook has no signed-in user, so forced RLS hides billing_refs from it. This one function is the only door.
  const [found] = await db.forTenant("webhook-lookup", "read", (tx) => tx.query<{ org_id: string; plan_code: PlanCode | null }>("SELECT org_id, plan_code FROM billing_company_for_ref($1)", [ref]));
  if (!found) return "unknown_company";
  const orgId = found.org_id;

  // Raised inside the transaction when a newer change turns out to be stored already: the transaction rolls back and the event is "ignored_old".
  const lostToNewer = new Error("a newer billing change is already stored");
  try {
    return await db.forTenant(orgId, "write", async (tx): Promise<EventResult> => {
      // FOR UPDATE: two events for one company queue up here, so the "newest change" we read is the newest one stored.
      const [current] = await tx.query<{ changed_at_s: number }>("SELECT extract(epoch FROM changed_at)::bigint::float8 AS changed_at_s FROM company_billing WHERE org_id = $1 FOR UPDATE", [orgId]);
      const newest = current?.changed_at_s ?? 0;
      // Stripe times have one-second resolution, so two events in the same second can't be put in order. Policy: the last one this server processes wins ("<", not "<="). That is the order our database sees them, not a guarantee about the order they were sent or arrived over the network.
      const older = event.created < newest;
      const change = decide(event, found.plan_code);
      const outcome = !change ? "ignored_type" : older ? "ignored_old" : "applied";
      const inserted = await tx.query("INSERT INTO stripe_events (event_id, org_id, type, created_at, outcome) VALUES ($1, $2, $3, to_timestamp($4), $5) ON CONFLICT (event_id) DO NOTHING RETURNING event_id", [event.id, orgId, event.type, event.created, outcome]);
      if (inserted.length === 0) return "duplicate";
      if (outcome !== "applied" || !change) return outcome;
      const written = await writeBillingChange(tx, orgId, change, event.created);
      if (!written) throw lostToNewer;
      // Remember the subscription, so later events about it (cancel, payment failed) find this company too.
      if (change.subscription) await tx.query("SELECT billing_register_ref($1, 'subscription', $2, NULL)", [change.subscription, change.plan]);
      return "applied";
    });
  } catch (error) {
    if (error === lostToNewer) return "ignored_old";
    throw error;
  }
}

type Change = { plan: PlanCode; status: CompanyPlan["status"]; customer: string | null; subscription: string | null };

/** What an event means for the company's plan, or null when it means nothing for us. `bought` is the plan recorded with the session. */
function decide(event: StripeEvent, bought: PlanCode | null): Change | null {
  const o = event.data.object;
  if (event.type === "checkout.session.completed") {
    const paid = o.payment_status === "paid" || o.payment_status === "no_payment_required";
    if (!paid || !bought || bought === "free") return null;
    return { plan: bought, status: "active", customer: str(o.customer), subscription: str(o.subscription) };
  }
  const status = str(o.status);
  if (event.type === "customer.subscription.deleted" || status === "canceled" || status === "unpaid" || status === "incomplete_expired") {
    return { plan: "free", status: "canceled", customer: str(o.customer), subscription: null };
  }
  // An active or past-due subscription keeps the plan the company bought; only the status changes.
  if (status === "active" || status === "trialing" || status === "past_due") {
    return { plan: bought && bought !== "free" ? bought : "team", status: status === "past_due" ? "past_due" : "active", customer: str(o.customer), subscription: str(o.id) };
  }
  return null;
}

