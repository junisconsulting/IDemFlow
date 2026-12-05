/**
 * License notices for the third-party code that ends up in the frontend bundle.
 *
 * MIT, BSD, ISC and Apache-2.0 all ask that their copyright notice travels
 * with every copy, and a minified bundle carries none. This Vite plugin writes
 * `THIRD-PARTY-NOTICES.txt` into the build output, with the license files of
 * every package that contributed a module to the bundle, so the notice ships
 * wherever `dist/` goes (the container image, a static host).
 *
 * A package that ships no license file is listed with the license its
 * package.json declares, and the build names it in a warning.
 *
 * The backend's dependencies need none of this: they are not bundled and sit
 * under `node_modules/` in the image, each with its own license file. Source
 * copied into the backend bundle is listed in COPIED_SOURCE all the same.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/**
 * Packages whose code reaches the output without being a JavaScript module:
 * Tailwind's base styles arrive through `@import "tailwindcss"` in index.css.
 */
const CSS_PACKAGES = ["tailwindcss"];

/**
 * Third-party source kept in the repository instead of `node_modules`, with
 * its license file beside it (paths relative to the project root). Listed
 * whichever bundle carries it: the Fluent icons ship in the backend bundle
 * (dist-server), and this file is the one notice the image ships.
 */
const COPIED_SOURCE = [
  { name: "shadcn/ui components (copied into src/components/ui)", licenseFile: "src/components/ui/LICENSE.md" },
  {
    name: "Fluent UI System Icons (copied into src/lib/baselines/tenantDocumentation/diagrams/icons.ts)",
    licenseFile: "src/lib/baselines/tenantDocumentation/diagrams/LICENSE-fluent-icons.txt",
  },
];

/** LICENSE, LICENCE, MIT-LICENSE, COPYING and NOTICE (Apache-2.0 asks for the latter too). */
const LICENSE_FILE = /(licen[sc]e|copying|notice)/i;

/**
 * The folder of the package a bundled module belongs to, or null for the
 * app's own modules and Vite's virtual ones. The LAST `node_modules` segment
 * counts, so a nested dependency is attributed to itself, not to its parent.
 */
export function packageRootOf(moduleId: string): string | null {
  // Rollup marks virtual modules with a NUL prefix and plugins append ?queries.
  const id = moduleId.replace(/^\0/, "").split("?")[0].replaceAll("\\", "/");
  const marker = "/node_modules/";
  const at = id.lastIndexOf(marker);
  if (at < 0) return null;
  const segments = id.slice(at + marker.length).split("/");
  const name = segments[0].startsWith("@") ? segments.slice(0, 2) : segments.slice(0, 1);
  return id.slice(0, at + marker.length) + name.join("/");
}

/**
 * One package's entry: name, version, declared license and its license files.
 * `hasLicenseFile` is false when the package ships none and the entry can
 * only repeat what its package.json declares.
 */
export function noticeFor(packageRoot: string): { key: string; text: string; hasLicenseFile: boolean } {
  const pkg = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  const license = typeof pkg.license === "string" ? pkg.license : "license not declared";
  const texts = readdirSync(packageRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .map((file) => readFileSync(path.join(packageRoot, file), "utf8").trim());
  const body = texts.length > 0
    ? texts.join("\n\n")
    : `The package ships no license file. Its package.json declares: ${license}.`;
  return {
    key: `${pkg.name}@${pkg.version}`,
    // An SPDX expression in package.json may already carry its own parentheses.
    text: `${pkg.name} ${pkg.version} ${license.startsWith("(") ? license : `(${license})`}\n\n${body}`,
    hasLicenseFile: texts.length > 0,
  };
}

const HEADER = `Third-party software in the IDemFlow web app

The packages below contributed code to this build of the IDemFlow frontend.
This file is generated at build time from the modules that went into the
bundle.`;

const SEPARATOR = `\n\n${"=".repeat(78)}\n\n`;

/** The Vite plugin: collects the notices while the bundle is generated. */
export function thirdPartyNotices(): Plugin {
  let projectRoot = process.cwd();
  return {
    name: "idemflow:third-party-notices",
    apply: "build",
    configResolved(config) {
      projectRoot = config.root;
    },
    generateBundle(_options, bundle) {
      const roots = new Set(CSS_PACKAGES.map((name) => path.join(projectRoot, "node_modules", name)));
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of Object.keys(chunk.modules)) {
          const root = packageRootOf(id);
          if (root) roots.add(root);
        }
      }
      const notices = new Map<string, string>();
      const withoutLicenseFile: string[] = [];
      for (const root of roots) {
        const notice = noticeFor(root);
        notices.set(notice.key, notice.text);
        if (!notice.hasLicenseFile) withoutLicenseFile.push(notice.key);
      }
      // React is in every build. If it is missing, module ids changed shape and
      // the file would ship incomplete without anyone noticing.
      if (![...notices.keys()].some((key) => key.startsWith("react@"))) {
        this.error("third-party notices: react is not among the bundled packages; the module ids may have changed shape");
      }
      if (withoutLicenseFile.length > 0) {
        this.warn(
          `third-party notices: ${withoutLicenseFile.length} bundled package(s) ship no license file and are listed ` +
            `with their declared license only: ${withoutLicenseFile.sort().join(", ")}`,
        );
      }
      for (const { name, licenseFile } of COPIED_SOURCE) {
        notices.set(name, `${name}\n\n${readFileSync(path.join(projectRoot, licenseFile), "utf8").trim()}`);
      }
      const entries = [...notices.keys()].sort().map((key) => notices.get(key));
      this.emitFile({
        type: "asset",
        fileName: "THIRD-PARTY-NOTICES.txt",
        source: [HEADER, ...entries].join(SEPARATOR) + "\n",
      });
    },
  };
}
