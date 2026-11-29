/**
 * Copies the demo company's sample sales into your own company, so your
 * signed-in account sees data. Run: npm run db:seed -- you@example.com
 *
 * It looks your company up in the auth database (D1) with wrangler, so you
 * must be logged in to wrangler. If you belong to several companies, it lists
 * them; run it again with --org <id> to choose one.
 */
import { execSync } from "node:child_process";
import { ORG_ID, copyDemoData, databaseUrl } from "./db.ts";
import { connectNeon } from "./neon-client.ts";

const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--org");
const orgFlag = args.includes("--org") ? args[args.indexOf("--org") + 1] : undefined;

if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
  console.error("Usage: npm run db:seed -- you@example.com [--org <companyId>]");
  process.exit(1);
}

// The email is checked by the strict pattern above before it goes into the
// command, so it can't carry quotes or other SQL. The SQL itself has no double
// quotes, so the command line works the same in Windows and Linux shells.
const sql =
  "SELECT o.id, o.name, m.role FROM member m JOIN user u ON u.id = m.userId " +
  `JOIN organization o ON o.id = m.organizationId WHERE u.email = '${email}' ORDER BY m.createdAt`;
const out = execSync(`npx wrangler d1 execute learn-mcp-auth-05 --remote --json --command "${sql}"`, {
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

const { db, close } = await connectNeon(databaseUrl());
try {
  const counts = await copyDemoData(db, orgId);
  console.log(`Copied the demo sales into company ${orgId}:`);
  for (const [table, n] of Object.entries(counts)) console.log(`  ${table}: ${n} new rows`);
} finally {
  await close();
}
