/**
 * Applies db/migrations/*.sql to EVERY tenant database (shared and dedicated),
 * in order, once each, so they always have the same schema. Creates a
 * dedicated database first if it doesn't exist yet. Run: npm run db:migrate
 */
import { join } from "node:path";
import { Pool } from "@neondatabase/serverless";
import { applyMigrations, readMigrations } from "./db.ts";
import { connectNeon } from "./neon-client.ts";
import { tenantDatabases, urlFor } from "./tenant-dbs.ts";

const dbs = tenantDatabases();
const migrations = readMigrations(join(import.meta.dirname, "..", "db", "migrations"));

// CREATE DATABASE can't run inside a transaction, so it gets its own connection.
const admin = new Pool({ connectionString: urlFor(dbs[0]!.database) });
for (const { database } of dbs.slice(1)) {
  const exists = (await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database])).rowCount;
  if (!exists) {
    await admin.query(`CREATE DATABASE ${database}`); // name checked by urlFor's pattern
    console.log(`created database ${database}`);
  }
}
await admin.end();

for (const { database, binding } of dbs) {
  console.log(`\n${database} (${binding}):`);
  const { db, close } = await connectNeon(urlFor(database));
  try {
    await applyMigrations(db, migrations, (line) => console.log(`  ${line}`));
  } finally {
    await close();
  }
}
