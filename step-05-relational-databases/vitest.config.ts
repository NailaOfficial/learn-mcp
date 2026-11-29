import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { pgService } from "./test/pg-service.ts";

// Two kinds of tests:
//   - db: plain Node tests of the migrations and the fixed SQL, against PGlite
//     (real Postgres in WebAssembly, in memory);
//   - worker: the whole server inside the real Workers runtime (workerd),
//     signing in through the real OAuth flow, with the database calls sent to
//     PGlite through the TEST_PG service binding instead of to Neon.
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
              miniflare: {
                // Test-only values; production uses wrangler vars and secrets.
                bindings: {
                  BASE_URL: "http://localhost",
                  BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
                  DATABASE_URL: "postgresql://not-used-in-tests",
                  TEST_MIGRATIONS: migrations,
                },
                serviceBindings: { TEST_PG: pgService },
              },
            }),
          ],
          test: {
            name: "worker",
            include: ["test/worker/**/*.test.ts"],
            setupFiles: ["./test/worker/apply-migrations.ts"],
            testTimeout: 30_000,
          },
        },
      ],
    },
  };
});
