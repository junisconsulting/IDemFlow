/**
 * Vitest config for INTEGRATION tests — real Microsoft Graph calls against
 * the DEV tenant with a delegated device-code session.
 *
 * Deliberately separate from the unit-test config in vite.config.ts:
 *   - guarded by tests/integration/tenantGuard.ts (aborts on wrong tenant),
 *   - strictly sequential (Graph rate limits, shared fixtures),
 *   - generous timeouts (Graph calls take seconds),
 *   - zero retries (a retried write test could double-mutate).
 *
 * Run via: npm run test:integration (first: npm run test:integration:login)
 */
import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    // Same "@" alias as the app — suites import the real engine code.
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.int.test.ts"],
    globalSetup: ["tests/integration/tenantGuard.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 60_000,
    hookTimeout: 120_000,
    retry: 0,
  },
});
