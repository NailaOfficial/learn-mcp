/**
 * Applies db/migrations/*.sql to the Neon branch in DATABASE_URL, in order,
 * once each. Run: npm run db:migrate
 */
import { join } from "node:path";
import { applyMigrations, databaseUrl, readMigrations } from "./db.ts";
import { connectNeon } from "./neon-client.ts";

const url = databaseUrl();
console.log(`Migrating ${new URL(url).hostname} (database ${new URL(url).pathname.slice(1)})`);
const { db, close } = await connectNeon(url);
try {
  await applyMigrations(db, readMigrations(join(import.meta.dirname, "..", "db", "migrations")));
} finally {
  await close();
}
