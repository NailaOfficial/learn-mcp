import { env } from "cloudflare:workers";

/**
 * Copies the demo sales into a company, as `npm run db:seed` does, in the
 * test database (PGlite behind the TEST_PG service binding, see
 * vitest.config.ts). The Worker itself reaches the same database through
 * getDb() in src/db.ts.
 */
export async function seedCompany(orgId: string): Promise<Record<string, number>> {
  const res = await (env as unknown as { TEST_PG: Fetcher }).TEST_PG.fetch("http://test-pg/seed", {
    method: "POST",
    body: JSON.stringify({ orgId }),
  });
  if (!res.ok) throw new Error(`seed failed: ${await res.text()}`);
  return (await res.json()) as Record<string, number>;
}
