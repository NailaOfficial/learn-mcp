import { env } from "cloudflare:workers";

/**
 * Test-only helpers for the two in-memory tenant databases (see
 * vitest.config.ts): TEST_PG is the shared database, TEST_PG_ENTERPRISE the
 * dedicated one. The Worker reaches the same databases through getDb().
 */
type Which = "shared" | "enterprise";
const service = (db: Which) =>
  (env as unknown as Record<string, Fetcher>)[db === "enterprise" ? "TEST_PG_ENTERPRISE" : "TEST_PG"]!;

async function post<T>(db: Which, path: string, body: unknown): Promise<T> {
  const res = await service(db).fetch(`http://test-pg/${path}`, { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} failed: ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * Copies the demo sales into a company, in the given database, as npm run db:seed does.
 * Step 20: the company is also put on the Business plan, so the many tests that use reports and imports are not stopped
 * by the Free plan. billing.test.ts puts a company back on Free or Team with setPlan.
 */
export async function seedCompany(orgId: string, db: Which = "shared"): Promise<Record<string, number>> {
  const counts = await post<Record<string, number>>(db, "seed", { orgId });
  await setPlan(orgId, "business");
  return counts;
}

/** Sets a company's plan the way a Stripe webhook would (row in the shared database; billing always lives there). */
export async function setPlan(orgId: string, plan: "free" | "team" | "business", changedAt = 1): Promise<void> {
  const { tx } = await post<{ tx: string }>("shared", "begin", { orgId, mode: "write" });
  await post("shared", "query", {
    tx,
    text: `INSERT INTO company_billing (org_id, plan_code, status, changed_at) VALUES ($1, $2, $3, to_timestamp($4))
           ON CONFLICT (org_id) DO UPDATE SET plan_code = excluded.plan_code, status = excluded.status, changed_at = excluded.changed_at`,
    params: [orgId, plan, plan === "free" ? "free" : "active", changedAt],
  });
  await post("shared", "end", { tx, commit: true });
}

/** Puts a company on a tier, as npm run tenant:set-tier does (row in the shared database). */
export function setTier(orgId: string, tier: Which): Promise<unknown> {
  return post("shared", "set-tier", { orgId, tier });
}

/** Rows a company has in one database, read as the connector (RLS on). */
export async function countOrders(orgId: string, db: Which): Promise<number> {
  const { tx } = await post<{ tx: string }>(db, "begin", { orgId, mode: "read" });
  try {
    const rows = await post<{ n: number }[]>(db, "query", { tx, text: "SELECT count(*)::int AS n FROM orders", params: [] });
    return rows[0]?.n ?? 0;
  } finally {
    await post(db, "end", { tx, commit: false });
  }
}

/** Loads a company's policies and product descriptions with test embeddings, as npm run embed does. */
export function loadPolicies(orgId: string, kind: "standard" | "strict", db: Which = "shared"): Promise<Record<string, number>> {
  return post(db, "knowledge", { orgId, kind });
}
