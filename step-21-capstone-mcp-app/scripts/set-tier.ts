/**
 * Moves a company to a tier: npm run tenant:set-tier -- you@example.com enterprise
 * (or shared). Writes the tenant router's row in the shared database as the
 * owner, then clears the KV cache key org:<orgId>:tenant so the next call uses
 * the new database at once. It does NOT copy data between databases: seed or
 * migrate the company's data into its new database yourself.
 */
import { execSync } from "node:child_process";
import { ORG_ID, databaseUrl } from "./db.ts";
import { connectNeon } from "./neon-client.ts";

const [email, tier] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const orgFlag = process.argv.includes("--org") ? process.argv[process.argv.indexOf("--org") + 1] : undefined;
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) || !["shared", "enterprise"].includes(tier ?? "")) {
  console.error("Usage: npm run tenant:set-tier -- you@example.com enterprise|shared [--org <companyId>]");
  process.exit(1);
}

// The email passed the strict pattern above, so it can't carry quotes or SQL.
const sql =
  "SELECT o.id, o.name, m.role FROM member m JOIN user u ON u.id = m.userId " +
  `JOIN organization o ON o.id = m.organizationId WHERE u.email = '${email}' ORDER BY m.createdAt`;
const out = execSync(`npx wrangler d1 execute ${process.env.STAGE === "staging" ? "learn-mcp-auth-21-staging" : "learn-mcp-auth-21"} --remote --json --command "${sql}"`, {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
const companies = (JSON.parse(out) as { results: { id: string; name: string }[] }[])[0]?.results ?? [];
const company = orgFlag ? companies.find((c) => c.id === orgFlag) : companies.length === 1 ? companies[0] : undefined;
if (!company || !ORG_ID.test(company.id)) {
  console.error(companies.length ? "Choose the company with --org <id>:" : `No account for ${email} yet.`);
  for (const c of companies) console.error(`  ${c.id}  ${c.name}`);
  process.exit(1);
}

const { db, close } = await connectNeon(databaseUrl());
try {
  await db.exec("BEGIN");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [company.id]);
  if (tier === "shared") {
    await db.query("DELETE FROM tenants WHERE org_id = $1", [company.id]);
  } else {
    await db.query(
      `INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
       ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, db_binding = EXCLUDED.db_binding, updated_at = now()`,
      [company.id],
    );
  }
  await db.exec("COMMIT");
} finally {
  await close();
}
execSync(`npx wrangler kv key delete "org:${company.id}:tenant" --binding CACHE --remote`, { stdio: "inherit" });
console.log(`${company.name} (${company.id}) is now on the ${tier} tier.`);
