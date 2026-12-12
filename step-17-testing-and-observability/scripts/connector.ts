/**
 * Gives the mcp_connector role (created by migration 0005) LOGIN and a new
 * random password, checks it really is least-privilege in every tenant
 * database, and creates one Hyperdrive config per database (shared and
 * enterprise), each with query caching OFF.
 *
 *   npm run db:connector                              first time: creates both Hyperdrive configs
 *   npm run db:connector -- --update SHARED_ID ENT_ID later: new password for both
 *
 * The password is generated here and handed straight to Hyperdrive. It is never
 * printed or written to a file. Run it again any time to rotate it.
 */
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Pool } from "@neondatabase/serverless";
import { databaseUrl } from "./db.ts";
import { tenantDatabases, urlFor } from "./tenant-dbs.ts";

const args = process.argv.slice(2);
// --update <sharedId> <enterpriseId>: new password for existing Hyperdrive configs.
const updateIds = args.includes("--update") ? args.slice(args.indexOf("--update") + 1, args.indexOf("--update") + 3) : undefined;
if (updateIds && (updateIds.length !== 2 || !updateIds.every((id) => /^[0-9a-f]{32}$/.test(id)))) {
  console.error("Usage: npm run db:connector -- --update <shared hyperdrive id> <enterprise hyperdrive id>");
  process.exit(1);
}

// base64url: letters, digits, - and _ only, so it is safe in a URL and in SQL quotes.
const password = randomBytes(24).toString("base64url");

// A role belongs to the whole branch, so one ALTER covers every tenant database.
const ownerPool = new Pool({ connectionString: databaseUrl() });
await ownerPool.query(`ALTER ROLE mcp_connector WITH LOGIN PASSWORD '${password}'`);
await ownerPool.end();

const dbs = tenantDatabases();
for (const [i, t] of dbs.entries()) {
  // Hyperdrive does its own pooling, so it connects to Neon's direct endpoint,
  // not the "-pooler" one (Cloudflare's Neon guide).
  const connector = new URL(urlFor(t.database));
  connector.username = "mcp_connector";
  connector.password = password;
  connector.hostname = connector.hostname.replace("-pooler.", ".");
  connector.search = "?sslmode=require";

  // Prove the role is what we think in this database before handing it over.
  const check = new Pool({ connectionString: connector.toString() });
  const [role] = (
    await check.query(
      `SELECT current_user AS name, current_database() AS database, r.rolbypassrls AS bypass_rls, r.rolsuper AS superuser,
              has_schema_privilege('public', 'CREATE') AS can_create,
              (SELECT count(*)::int FROM orders) AS orders_without_company
       FROM pg_roles r WHERE r.rolname = current_user`,
    )
  ).rows as { name: string; database: string; bypass_rls: boolean; superuser: boolean; can_create: boolean; orders_without_company: number }[];
  await check.end();
  console.log("Connector role:", role);
  if (!role || role.bypass_rls || role.superuser || role.can_create || role.orders_without_company !== 0) {
    console.error(`The connector role is NOT least-privilege in ${t.database}. Stopping: Hyperdrive was not changed.`);
    process.exit(1);
  }

  const conn = `"${connector.toString()}"`;
  const cmd = updateIds
    ? `npx wrangler hyperdrive update ${updateIds[i]} --connection-string=${conn} --caching-disabled`
    : `npx wrangler hyperdrive create ${t.hyperdriveName} --connection-string=${conn} --caching-disabled`;
  execSync(cmd, { stdio: ["ignore", "inherit", "inherit"] });
  console.log(`OK: ${t.database} -> Hyperdrive ${t.hyperdriveName} (binding ${t.binding}), caching off.\n`);
}
console.log(updateIds ? "Both Hyperdrive configs have the new password." : 'Copy both "id"s above into wrangler.jsonc (HYPERDRIVE, then HYPERDRIVE_ENTERPRISE). They are not secrets.');
