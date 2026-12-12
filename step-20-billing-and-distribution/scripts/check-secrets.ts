/**
 * npm run secrets:check
 * Looks through the files git tracks (and the new ones it would add) for things that look like secrets, and fails
 * if it finds one. It is a safety net, not a proof: it knows common shapes only. .dev.vars is git-ignored; this
 * checks nothing else slipped in.
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execSync("git ls-files --cached --others --exclude-standard -- .", { encoding: "utf8" }).split("\n").filter(Boolean);
const patterns: [string, RegExp][] = [
  ["Neon or Postgres connection string with a password", /postgres(?:ql)?:\/\/[^:\s'"]+:(?!unused|PASSWORD|password|<|\.\.\.)[^@\s'"]{6,}@(?!127\.0\.0\.1|localhost)/],
  ["Anthropic API key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["Stripe key", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/],
  ["Stripe webhook secret", /whsec_(?!test|replace|fake|example)[A-Za-z0-9+/=_-]{20,}/],
  ["Cloudflare API token shape", /\bcf[a-z]*_[A-Za-z0-9_-]{30,}/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["a secret assignment with a real-looking value", /(?:BETTER_AUTH_SECRET|REQUEST_STATE_SECRET|ANTHROPIC_API_KEY|EVAL_MCP_TOKEN)\s*[=:]\s*['"]?(?!replace-with|test-only|your-|<)[A-Za-z0-9+/_=-]{24,}/],
];
let bad = 0;
for (const f of files) {
  if (/(^|\/)(package-lock\.json|node_modules\/)/.test(f) || /\.(png|jpg|ico|woff2?)$/.test(f)) continue;
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch {
    continue;
  }
  text.split("\n").forEach((line, i) => {
    for (const [what, re] of patterns) {
      if (re.test(line)) {
        console.error(`${f}:${i + 1}: looks like ${what}`);
        bad = 1;
      }
    }
  });
}
console.log(bad ? "\nSecrets check FAILED. Remove the value, rotate the secret, and keep it in .dev.vars or a Wrangler secret." : `Secrets check passed (${files.length} files).`);
process.exit(bad);
