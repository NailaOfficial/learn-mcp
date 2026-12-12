import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { makePgService, pgService } from "./test/pg-service.ts";

// Two kinds of tests:
//   - db: plain Node tests of the migrations and the fixed SQL, against PGlite
//     (real Postgres in WebAssembly, in memory);
//   - worker: the whole server inside the real Workers runtime (workerd),
//     signing in through the real OAuth flow, with the database calls sent to
//     PGlite through the TEST_PG service binding instead of to Neon.
// Wrangler needs a local connection string for the HYPERDRIVE binding. It is
// never dialled in tests: with TEST_PG present, getDb() uses PGlite instead.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??= "postgres://unused:unused@127.0.0.1:9/unused";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE ??= "postgres://unused:unused@127.0.0.1:9/unused";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    test: {
      projects: [
        {
          test: { name: "db", include: ["test/db/**/*.test.ts"], environment: "node", testTimeout: 30_000 },
        },
        {
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.jsonc" },
              // The AI binding (Workers AI) is always remote. Tests use the test embedder and
              // never call it, so they must not need a Cloudflare login or API token.
              remoteBindings: false,
              miniflare: {
                // wrangler.jsonc has the day the step was created (2026-12-06), but the
                // installed workerd (1.20261123) only knows dates up to 2026-11-30, and
                // the test runtime refuses a newer one. `wrangler dev` falls back to the
                // newest supported date by itself; the tests are told to do the same.
                // The deployed Worker still uses the date in wrangler.jsonc.
                compatibilityDate: "2026-11-30",
                // Test-only values; production uses wrangler vars and secrets.
                bindings: {
                  BASE_URL: "http://localhost",
                  BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
                  REQUEST_STATE_SECRET: "test-only-request-state-secret-0123456789abcdef-xyz",
                  // Step 20: fake Stripe values. The tests sign their own webhooks and stub Stripe's API; nothing reaches Stripe.
                  STRIPE_SECRET_KEY: "sk_test_fake_for_tests_only",
                  STRIPE_WEBHOOK_SECRET: "whsec_test_only_0123456789abcdef",
                  SHOW_UPGRADE: "true",
                  // Tests embed with the deterministic test embedder (src/embedding.ts), never Workers AI.
                  EMBEDDER: "test",
                  SEARCH_THRESHOLD: "0.25",
                  PRODUCT_THRESHOLD: "0.25",
                  TEST_MIGRATIONS: migrations,
                },
                // The shared and the dedicated tenant database, as two PGlite instances.
                serviceBindings: { TEST_PG: pgService, TEST_PG_ENTERPRISE: makePgService() },
              },
            }),
          ],
          test: {
            name: "worker",
            include: ["test/worker/**/*.test.ts", "test/tenancy/**/*.test.ts"],
            setupFiles: ["./test/worker/apply-migrations.ts"],
            testTimeout: 30_000,
          },
        },
      ],
    },
  };
});
