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

/** Puts the sample inventory into a company, in the given database, as npm run db:seed does. */
export function seedCompany(orgId: string, db: Which = "shared"): Promise<Record<string, number>> {
  return post<Record<string, number>>(db, "seed", { orgId });
}

/** Puts a company on a tier, as npm run tenant:set-tier does (row in the shared database). */
export function setTier(orgId: string, tier: Which): Promise<unknown> {
  return post("shared", "set-tier", { orgId, tier });
}

/** Runs one statement as the connector for a company (RLS on) and returns the rows. For checking what a tool really wrote. */
export async function sqlAs<T = Record<string, unknown>>(orgId: string, text: string, params: unknown[] = [], db: Which = "shared", mode: "read" | "write" = "read"): Promise<T[]> {
  const { tx } = await post<{ tx: string }>(db, "begin", { orgId, mode });
  try {
    return await post<T[]>(db, "query", { tx, text, params });
  } finally {
    await post(db, "end", { tx, commit: mode === "write" });
  }
}


/** One statement as the OWNER (not the connector): what the owner does by hand, such as loading a product or a supplier's note. */
export function ownerSql<T = Record<string, unknown>>(text: string, params: unknown[] = [], db: Which = "shared"): Promise<T[]> {
  return post<T[]>(db, "owner", { text, params });
}
