import { env } from "cloudflare:workers";
import type { Db } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;

export type Settings = {
  currency: (typeof CURRENCIES)[number];
  fiscal_year_start_month: number;
  po_approval_limit: number;
  updated_at: string | null;
};

export const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscal_year_start_month: 7, po_approval_limit: 0, updated_at: null };

const SELECT = `SELECT currency, fiscal_year_start_month, po_approval_limit::float8 AS po_approval_limit,
                       to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
                FROM company_settings WHERE org_id = $1`;

/**
 * A company's settings: from the KV cache under org:<orgId>:settings, else
 * from its database (through the tenant router), then cached for 5 minutes.
 * A company that never saved settings gets the defaults.
 */
export async function getSettings(ctx: TenantContext, db: Db): Promise<{ settings: Settings; from: "cache" | "database" }> {
  const key = tenantKey(ctx, "settings");
  const cached = await env.CACHE.get<Settings>(key, "json");
  if (cached) return { settings: cached, from: "cache" };
  const [row] = await db.forTenant(ctx.orgId, "read", (tx) => tx.query<Settings>(SELECT, [ctx.orgId]));
  const settings = row ?? DEFAULT_SETTINGS;
  await env.CACHE.put(key, JSON.stringify(settings), { expirationTtl: 300 });
  return { settings, from: "database" };
}

/** Saves the changed fields, then clears the cache so the next read sees them at once. */
export async function updateSettings(ctx: TenantContext, db: Db, change: Partial<Omit<Settings, "updated_at">>): Promise<Settings> {
  const current = (await getSettings(ctx, db)).settings;
  const next = { ...current, ...change };
  const [row] = await db.forTenant(ctx.orgId, "write", async (tx) => {
    await tx.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, po_approval_limit, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency,
         fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
         po_approval_limit = EXCLUDED.po_approval_limit, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ctx.orgId, next.currency, next.fiscal_year_start_month, next.po_approval_limit, ctx.userId],
    );
    return tx.query<Settings>(SELECT, [ctx.orgId]);
  });
  await env.CACHE.delete(tenantKey(ctx, "settings"));
  return row ?? next;
}
