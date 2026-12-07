/**
 * Loads a company's sales policies and product descriptions, embedded with the
 * real model (bge-m3 on Workers AI). Run: npm run embed -- you@example.com [--db enterprise] [--policies standard|strict] [--org <id>]
 *
 * It finds your company in the auth database (D1) with wrangler, like db:seed,
 * so you must be logged in to wrangler. By default the shared-database company
 * gets the "standard" rules (discount without approval up to 10%) and the
 * enterprise one the "strict" rules (5%), so the same question has a different
 * answer in each company. The embedding calls use your Cloudflare account's
 * free daily Workers AI allowance (about 50 short texts here).
 */
import { execSync } from "node:child_process";
import { ORG_ID } from "./db.ts";
import { loadKnowledge, type PolicyKind } from "./knowledge.ts";
import { connectNeon } from "./neon-client.ts";
import { realEmbedder } from "./real-embedder.ts";
import { tenantDatabases, urlFor } from "./tenant-dbs.ts";

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const email = args.find((a, i) => !a.startsWith("--") && !["--org", "--db", "--policies"].includes(args[i - 1] ?? ""));
const dbFlag = flag("--db") ?? "shared";
const target = tenantDatabases()[dbFlag === "enterprise" ? 1 : 0]!;
const kind = (flag("--policies") ?? (dbFlag === "enterprise" ? "strict" : "standard")) as PolicyKind;

if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) || !["standard", "strict"].includes(kind)) {
  console.error("Usage: npm run embed -- you@example.com [--db enterprise] [--policies standard|strict] [--org <companyId>]");
  process.exit(1);
}

// Same safe lookup as db:seed: the email is checked by the strict pattern above.
const sql =
  "SELECT o.id, o.name, m.role FROM member m JOIN user u ON u.id = m.userId " +
  `JOIN organization o ON o.id = m.organizationId WHERE u.email = '${email}' ORDER BY m.createdAt`;
const out = execSync(`npx wrangler d1 execute ${process.env.STAGE === "staging" ? "learn-mcp-auth-20-staging" : "learn-mcp-auth-20"} --remote --json --command "${sql}"`, {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
const companies = (JSON.parse(out) as { results: { id: string; name: string; role: string }[] }[])[0]?.results ?? [];
if (companies.length === 0) {
  console.error(`No account for ${email} yet. Sign in once from Claude or ChatGPT, then run this again.`);
  process.exit(1);
}
let orgId = flag("--org");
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

const { embedder, close: closeAi } = await realEmbedder();
const { db, close } = await connectNeon(urlFor(target.database));
try {
  const r = await loadKnowledge(db, orgId, kind, embedder);
  console.log(`Loaded the "${kind}" policies into company ${orgId}, database ${target.database}:`);
  console.log(`  documents: ${r.documents}, passages: ${r.passages}, product descriptions: ${r.products}`);
} finally {
  await close();
  await closeAi();
}
