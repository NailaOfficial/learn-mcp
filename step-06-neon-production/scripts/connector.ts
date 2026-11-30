/**
 * Gives the mcp_connector role (created by migration 0005) LOGIN and a new
 * random password, checks it really is least-privilege, and creates the
 * Hyperdrive config with that connection string and query caching OFF.
 *
 *   npm run db:connector                 first time: creates Hyperdrive
 *   npm run db:connector -- --update ID  later: new password for an existing Hyperdrive
 *
 * The password is generated here and handed straight to Hyperdrive. It is never
 * printed or written to a file. Run it again any time to rotate it.
 */
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Pool } from "@neondatabase/serverless";
import { databaseUrl } from "./db.ts";

const args = process.argv.slice(2);
const updateId = args.includes("--update") ? args[args.indexOf("--update") + 1] : undefined;
if (args.includes("--update") && !/^[0-9a-f]{32}$/.test(updateId ?? "")) {
  console.error("Usage: npm run db:connector -- --update <hyperdrive id, 32 hex characters>");
  process.exit(1);
}

const owner = new URL(databaseUrl());
// base64url: letters, digits, - and _ only, so it is safe in a URL and in SQL quotes.
const password = randomBytes(24).toString("base64url");

const ownerPool = new Pool({ connectionString: owner.toString() });
await ownerPool.query(`ALTER ROLE mcp_connector WITH LOGIN PASSWORD '${password}'`);
await ownerPool.end();

// Hyperdrive does its own pooling, so it connects to Neon's direct endpoint,
// not the "-pooler" one (Cloudflare's Neon guide).
const connector = new URL(owner.toString());
connector.username = "mcp_connector";
connector.password = password;
connector.hostname = connector.hostname.replace("-pooler.", ".");
connector.search = "?sslmode=require";

// Prove the role is what we think before handing it over.
const check = new Pool({ connectionString: connector.toString() });
const [role] = (
  await check.query(
    `SELECT current_user AS name, r.rolbypassrls AS bypass_rls, r.rolsuper AS superuser,
            has_schema_privilege('public', 'CREATE') AS can_create,
            (SELECT count(*)::int FROM orders) AS orders_without_company
     FROM pg_roles r WHERE r.rolname = current_user`,
  )
).rows as { name: string; bypass_rls: boolean; superuser: boolean; can_create: boolean; orders_without_company: number }[];
await check.end();
console.log("Connector role:", role);
if (!role || role.bypass_rls || role.superuser || role.can_create || role.orders_without_company !== 0) {
  console.error("The connector role is NOT least-privilege. Stopping: Hyperdrive was not changed.");
  process.exit(1);
}
console.log("OK: no BYPASSRLS, not a superuser, can't create tables, sees no orders without a company.");

const conn = `"${connector.toString()}"`;
const cmd = updateId
  ? `npx wrangler hyperdrive update ${updateId} --connection-string=${conn} --caching-disabled`
  : `npx wrangler hyperdrive create learn-mcp-step-06 --connection-string=${conn} --caching-disabled`;
execSync(cmd, { stdio: ["ignore", "inherit", "inherit"] });
console.log(
  updateId
    ? "Hyperdrive updated with the new password."
    : 'Copy the "id" above into wrangler.jsonc (hyperdrive, binding HYPERDRIVE). It is not a secret.',
);
