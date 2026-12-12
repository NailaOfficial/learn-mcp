/**
 * npm run stripe:setup: creates Stockroom's two paid plans in Stripe TEST mode, once.
 * It reads STRIPE_SECRET_KEY from .dev.vars (git-ignored) or from the environment, refuses anything that is not a
 * test key, and is safe to run again: a price whose lookup key already exists is left alone.
 *
 * The prices must match the `plans` table (migration 0017): Team $19 a month, Business $79 a month. The server finds a
 * price by its lookup key, so no Stripe ID is copied into the code or the database.
 */
import { existsSync, readFileSync } from "node:fs";

const PLANS = [
  { lookupKey: "stockroom_team_monthly", name: "Stockroom Team", cents: 1900 },
  { lookupKey: "stockroom_business_monthly", name: "Stockroom Business", cents: 7900 },
] as const;

function readKey(): string {
  const fromEnv = process.env.STRIPE_SECRET_KEY;
  if (fromEnv) return fromEnv;
  if (existsSync(".dev.vars")) {
    const line = readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith("STRIPE_SECRET_KEY="));
    if (line) return line.slice("STRIPE_SECRET_KEY=".length).trim();
  }
  throw new Error("STRIPE_SECRET_KEY is not set. Put it in .dev.vars (see .dev.vars.example).");
}

const key = readKey();
if (!/^(sk|rk)_test_/.test(key) || key.includes("replace_me")) throw new Error("Use a Stripe TEST-mode key (it starts with sk_test_). This bootcamp never uses live keys.");

async function stripe<T>(method: "GET" | "POST", path: string, form?: Record<string, string>): Promise<T> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const body = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Stripe said no (${res.status}): ${body.error?.message ?? "unknown"}`);
  return body;
}

for (const plan of PLANS) {
  const found = await stripe<{ data: { id: string }[] }>("GET", `prices?lookup_keys[]=${plan.lookupKey}&active=true&limit=1`);
  if (found.data[0]) {
    console.log(`already there: ${plan.name} (${plan.lookupKey})`);
    continue;
  }
  const product = await stripe<{ id: string }>("POST", "products", { name: plan.name });
  await stripe("POST", "prices", {
    product: product.id,
    currency: "usd",
    unit_amount: String(plan.cents),
    "recurring[interval]": "month",
    lookup_key: plan.lookupKey,
  });
  console.log(`created: ${plan.name} (${plan.lookupKey}), $${plan.cents / 100} a month`);
}

console.log(`
Next, in the Stripe dashboard (Test mode): Developers, Webhooks, Add endpoint.
  URL:    <your Worker URL>/stripe/webhook
  Events: checkout.session.completed, customer.subscription.updated, customer.subscription.deleted
Then copy the endpoint's signing secret (whsec_...) and set it with: npx wrangler secret put STRIPE_WEBHOOK_SECRET
`);
export {};
