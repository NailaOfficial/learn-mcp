/**
 * Every tenant database on this step's Neon branch. The shared one is the
 * database in DATABASE_URL (neondb); each dedicated one is another database
 * on the same branch, reached with the same owner role.
 * To add a dedicated company: add a line here and a Hyperdrive binding in
 * wrangler.jsonc, then npm run db:migrate and npm run db:connector.
 */
import { databaseUrl } from "./db.ts";

export type TenantDb = { binding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE"; database: string; hyperdriveName: string };

export function tenantDatabases(): TenantDb[] {
  // STAGE=staging (PowerShell: $env:STAGE="staging") makes the Hyperdrive configs for the staging environment.
  const sfx = process.env.STAGE === "staging" ? "-staging" : "";
  const shared = new URL(databaseUrl()).pathname.slice(1) || "neondb";
  return [
    { binding: "HYPERDRIVE", database: shared, hyperdriveName: `learn-mcp-step-21${sfx}` },
    { binding: "HYPERDRIVE_ENTERPRISE", database: "stockroom_enterprise", hyperdriveName: `learn-mcp-step-21${sfx}-enterprise` },
  ];
}

/** The owner connection string for one database on the branch. */
export function urlFor(database: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(database)) throw new Error(`Not a database name: ${database}`);
  const u = new URL(databaseUrl());
  u.pathname = `/${database}`;
  return u.toString();
}
