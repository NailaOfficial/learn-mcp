/**
 * Puts the sample inventory (suppliers, products, stock, one purchase order) into your own
 * company, so your signed-in account sees data. Run: npm run db:seed -- you@example.com
 *
 * It looks your company up in the auth database (D1) with wrangler, so you
 * must be logged in to wrangler. If you belong to several companies, it lists
 * them; run it again with --org <id> to choose one.
 */
import { execSync } from "node:child_process";
import { ORG_ID, copyDemoData } from "./db.ts";
import { connectNeon } from "./neon-client.ts";
import { tenantDatabases, urlFor } from "./tenant-dbs.ts";

const args = process.argv.slice(2);
const email = args.find((a, i) => !a.startsWith("--") && !["--org", "--db"].includes(args[i - 1] ?? ""));
const orgFlag = args.includes("--org") ? args[args.indexOf("--org") + 1] : undefined;
// --db enterprise: seed the company in its dedicated database instead of the shared one.
const dbFlag = args.includes("--db") ? args[args.indexOf("--db") + 1] : "shared";
const target = tenantDatabases()[dbFlag === "enterprise" ? 1 : 0]!;

if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
  console.error("Usage: npm run db:seed -- you@example.com [--org <companyId>] [--db enterprise]");
  process.exit(1);
}

// The email is checked by the strict pattern above before it goes into the
// command, so it can't carry quotes or other SQL. The SQL itself has no double
// quotes, so the command line works the same in Windows and Linux shells.
const sql =
  "SELECT o.id, o.name, m.role FROM member m JOIN user u ON u.id = m.userId " +
  `JOIN organization o ON o.id = m.organizationId WHERE u.email = '${email}' ORDER BY m.createdAt`;
const out = execSync(`npx wrangler d1 execute ${process.env.STAGE === "staging" ? "learn-mcp-auth-21-staging" : "learn-mcp-auth-21"} --remote --json --command "${sql}"`, {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
const companies = (JSON.parse(out) as { results: { id: string; name: string; role: string }[] }[])[0]?.results ?? [];
if (companies.length === 0) {
  console.error(`No account for ${email} yet. Sign in once from Claude or ChatGPT, then run this again.`);
  process.exit(1);
}

let orgId = orgFlag;
if (!orgId) {
  if (companies.length > 1) {
    console.log(`${email} belongs to ${companies.length} companies:`);
    for (const c of companies) console.log(`  ${c.id}  ${c.name} (${c.role})`);
    console.log("Run again with --org <id> to choose one.");
    process.exit(1);
  }
  orgId = companies[0]!.id;
}
if (!ORG_ID.test(orgId) || !companies.some((c) => c.id === orgId)) {
  console.error(`${email} is not a member of company ${orgId}.`);
  process.exit(1);
}

const { db, close } = await connectNeon(urlFor(target.database));
try {
  const counts = await copyDemoData(db, orgId);
  console.log(`Added the sample inventory to company ${orgId}, database ${target.database}:`);
  for (const [table, n] of Object.entries(counts)) console.log(`  ${table}: ${n} new rows`);
} finally {
  await close();
}
