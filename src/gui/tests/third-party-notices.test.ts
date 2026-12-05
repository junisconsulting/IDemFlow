/**
 * The license notices of the frontend bundle (third-party-notices.ts).
 *
 * What is pinned: a bundled module is attributed to the right package folder,
 * whatever shape Rollup gives its id, a package's entry carries its real
 * license text, and a package without a license file is reported as such
 * instead of passing for a complete entry. A wrong attribution would ship a
 * build without a notice the license asks for, and nothing else would notice.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { noticeFor, packageRootOf } from "../third-party-notices";

describe("packageRootOf", () => {
  it("finds the package folder of a plain and of a scoped package", () => {
    expect(packageRootOf("/app/node_modules/react/index.js")).toBe("/app/node_modules/react");
    expect(packageRootOf("/app/node_modules/@azure/msal-browser/dist/index.mjs")).toBe(
      "/app/node_modules/@azure/msal-browser",
    );
  });

  it("attributes a nested dependency to itself, not to its parent", () => {
    expect(packageRootOf("/app/node_modules/jspdf/node_modules/fflate/esm/browser.js")).toBe(
      "/app/node_modules/jspdf/node_modules/fflate",
    );
  });

  it("reads through Rollup's virtual prefix, plugin queries and Windows separators", () => {
    expect(packageRootOf("\0/app/node_modules/react/index.js?commonjs-module")).toBe("/app/node_modules/react");
    expect(packageRootOf("C:\\app\\node_modules\\clsx\\dist\\clsx.mjs")).toBe("C:/app/node_modules/clsx");
  });

  it("returns null for the app's own modules and for virtual ones", () => {
    expect(packageRootOf("/app/src/main.tsx")).toBeNull();
    expect(packageRootOf("\0vite/preload-helper.js")).toBeNull();
  });
});

describe("noticeFor", () => {
  it("carries the package's name, version, declared license and license text", () => {
    const require = createRequire(import.meta.url);
    const reactRoot = path.dirname(require.resolve("react/package.json"));
    const { key, text, hasLicenseFile } = noticeFor(reactRoot);
    expect(hasLicenseFile).toBe(true);
    expect(key).toMatch(/^react@\d+\.\d+\.\d+$/);
    expect(text).toMatch(/^react \d+\.\d+\.\d+ \(MIT\)\n\n/);
    expect(text).toContain("Permission is hereby granted, free of charge");
  });

  it("says so when a package ships no license file, and finds one named MIT-LICENSE", () => {
    const root = mkdtempSync(path.join(tmpdir(), "notices-"));
    try {
      writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "bare", version: "1.2.3", license: "MIT" }));
      const bare = noticeFor(root);
      expect(bare.hasLicenseFile).toBe(false);
      expect(bare.text).toBe("bare 1.2.3 (MIT)\n\nThe package ships no license file. Its package.json declares: MIT.");

      writeFileSync(path.join(root, "MIT-LICENSE.txt"), "Copyright (c) someone\n");
      const licensed = noticeFor(root);
      expect(licensed.hasLicenseFile).toBe(true);
      expect(licensed.text).toContain("Copyright (c) someone");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
