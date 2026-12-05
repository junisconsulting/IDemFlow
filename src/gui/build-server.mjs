/**
 * Bundle the baselines engine for the Express backend.
 *
 * The backend is plain CommonJS with no compile step, but the scheduled
 * "Baseline drift report" must run the SAME verify engine as the Drift
 * Overview, and "Permission Watch" the same resolver as Permission Check.
 * So the TypeScript code is bundled into
 * `dist-server/baselines.cjs` (entry: src/lib/baselines/backendEntry.ts),
 * which automation-engine.cjs requires lazily when either automation runs.
 *
 * Runs as part of `npm run build` (and therefore in the Docker build
 * stage, where esbuild is installed) and before `npm run dev:all`.
 *
 * Two structural guarantees are enforced here rather than by review:
 *   - no dependency from node_modules in the bundle (React / MSAL would
 *     mean something imported a browser module into the backend path)
 *   - no apply code in the bundle, so a scheduled run cannot write to
 *     the tenant however the engine evolves
 * The bundle is only written when both hold.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const outfile = join(root, "dist-server", "baselines.cjs");

const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/lib/baselines/backendEntry.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  // The `@/` alias lives in tsconfig.app.json; the root tsconfig only
  // holds project references, which esbuild does not follow.
  tsconfig: "tsconfig.app.json",
  outfile,
  write: false,
  metafile: true,
  logLevel: "warning",
  // runtimeConfig reads import.meta.env inside a function the headless
  // path never calls — the warning would only be noise.
  logOverride: { "empty-import-meta": "silent" },
});

const forbidden = Object.keys(result.metafile.inputs).filter(
  (input) => input.includes("node_modules") || /baselineApply/i.test(input),
);
if (forbidden.length > 0) {
  console.error(
    "build-server: refusing to write dist-server/baselines.cjs — the backend bundle must not contain:\n" +
      forbidden.map((input) => `  ${input}`).join("\n"),
  );
  process.exit(1);
}

mkdirSync(dirname(outfile), { recursive: true });
for (const file of result.outputFiles) writeFileSync(file.path, file.contents);
console.log(`build-server: wrote ${outfile}`);
