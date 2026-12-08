/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { execSync } from "child_process";
import { readFileSync } from "fs";
import { thirdPartyNotices } from "./third-party-notices";

// Read version from package.json so we have a single source of truth.
const pkg = JSON.parse(
  readFileSync(path.resolve(__dirname, "package.json"), "utf-8")
);

// Short git commit hash for support/debugging — falls back to "dev" if git
// is unavailable (e.g. when building outside the repo).
let commitHash = "dev";
try {
  commitHash = execSync("git rev-parse --short HEAD", {
    cwd: __dirname,
    stdio: ["ignore", "pipe", "ignore"],
  })
    .toString()
    .trim();
} catch {
  // Leave commitHash as "dev"
}

export default defineConfig({
  // thirdPartyNotices writes dist/THIRD-PARTY-NOTICES.txt (license texts of the bundled packages).
  plugins: [react(), tailwindcss(), thirdPartyNotices()],
  define: {
    // Injected at build time — consumed by src/config/vendor.ts
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __COMMIT_HASH__: JSON.stringify(commitHash),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    // Unit tests only: pure logic, no DOM, no network. Integration tests
    // (tests/integration/, real DEV-tenant Graph calls) run via
    // `npm run test:integration` with their own config.
    environment: "node",
    include: ["src/**/*.test.ts", "tests/*.test.{ts,cjs,mjs}"],
    exclude: ["**/node_modules/**", "**/dist/**", "tests/integration/**"],
  },
  server: {
    // The Express backend persists runtime state into JSON files that live
    // alongside server.cjs in the Vite project root. They are read by the
    // backend at runtime but never imported by the frontend bundle. Without
    // explicit ignores, Vite's file watcher treats every backend write as a
    // source change and triggers a full page reload — which silently resets
    // the active Settings tab (Tabs defaultValue="connection") and any other
    // unsaved UI state. Ignoring these paths keeps the SPA stable while the
    // admin saves notification templates, resets them, runs automations, etc.
    watch: {
      ignored: [
        "**/notification-templates.json",
        "**/notification-config.json",
        "**/automations.json",
        "**/posture-overrides.json",
        "**/ca-governance.json",
        "**/app-attestations.json",
        "**/pim-activation-history.json",
        "**/tenants.json",
        "**/cleanup-records.json",
        "**/customer-logo",
        "**/customer-logo.tmp",
      ],
    },
    // Proxy API calls to the Express backend during development.
    // Port 3030 — see server.cjs for the rationale (port 3000 frequently
    // collides with Docker/WSL/other local services). Keep this in sync
    // with the PORT default in server.cjs.
    proxy: {
      "/api": {
        target: "http://localhost:3030",
        changeOrigin: true,
      },
    },
  },
});
