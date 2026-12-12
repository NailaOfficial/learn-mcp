import type { Tx } from "./db";

/** What a Stripe event means for a company's plan (see decide in billing.ts). */
export type BillingChange = { plan: string; status: string; customer: string | null; subscription: string | null };

/**
 * Stores a company's plan, but only if no NEWER change is stored already (an equal time may overwrite: the last processed write wins, see applyStripeEvent). The WHERE is
 * decided by the database in the same statement as the write, so a read made a moment earlier can't let an old event overwrite a new one.
 * Returns false when the stored change was newer and nothing was written.
 */
export async function writeBillingChange(tx: Tx, orgId: string, change: BillingChange, created: number): Promise<boolean> {
  const written = await tx.query(
    `INSERT INTO company_billing (org_id, plan_code, status, stripe_customer_id, stripe_subscription_id, changed_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, to_timestamp($6), now())
     ON CONFLICT (org_id) DO UPDATE SET plan_code = excluded.plan_code, status = excluded.status,
       stripe_customer_id = coalesce(excluded.stripe_customer_id, company_billing.stripe_customer_id),
       stripe_subscription_id = coalesce(excluded.stripe_subscription_id, company_billing.stripe_subscription_id),
       changed_at = excluded.changed_at, updated_at = now()
     WHERE company_billing.changed_at <= excluded.changed_at
     RETURNING org_id`,
    [orgId, change.plan, change.status, change.customer, change.subscription, created],
  );
  return written.length > 0;
}
