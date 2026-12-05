/**
 * Generate IDemFlow's tier data from Microsoft's facts (ADR 0017).
 *
 * Reads the curated lists and exceptions in src/data/tiering/{rules,exceptions}/, validates them
 * before any read, reads Microsoft's facts, applies the rules (src/lib/tiering/rules/) and
 * writes entra-roles.json, application-permissions.json and azure-roles.json. Any failed read
 * or invalid file exits non-zero and writes nothing.
 *
 *   node generate-tier-data.mjs --local                 # DEV tenant, integration test sessions
 *   node generate-tier-data.mjs --summary <file>        # CI: tokens from the environment
 *   node generate-tier-data.mjs --from-facts <dir>      # offline, from facts saved earlier
 *   ... --save-facts <dir>                              # also keep the facts that were read
 *
 * CI passes two access tokens of its federated identity (spec decisions 40, 41):
 * TIER_DATA_GRAPH_TOKEN (Microsoft Graph) and TIER_DATA_ARM_TOKEN (Azure Resource Manager).
 * Locally (spec decision 56), Graph is read through the integration tests' delegated DEV session
 * and ARM through the integration app's app-only token.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const dataDir = join(root, "src", "data", "tiering");
const { values: args } = parseArgs({
  options: {
    local: { type: "boolean", default: false },
    summary: { type: "string" },
    "from-facts": { type: "string" },
    "save-facts": { type: "string" },
  },
});

/** The rules engine, bundled in memory: the same TypeScript the unit tests run. */
async function loadEngine() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["src/lib/tiering/rules/generate.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    tsconfig: "tsconfig.app.json",
    write: false,
    logLevel: "warning",
  });
  const code = Buffer.from(result.outputFiles[0].contents).toString("base64");
  return import(`data:text/javascript;base64,${code}`);
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** A JSON GET with a bearer token; throws on any non-2xx answer. */
function bearerGet(token) {
  return async (url) => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "Accept-Language": "en-US" } });
    if (!res.ok) throw new Error(`GET ${url.split("?")[0]} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  };
}
/** A JSON GET without a token, for the public devx permissions file. */
async function anonymousGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} answered ${res.status}`);
  return res.json();
}

/** Tokens for the run: the DEV integration sessions locally, the environment in CI. */
async function tokens() {
  if (args.local) {
    const { getToken, assertDevTenant } = await import("./tests/integration/auth.mjs");
    const { getAppOnlyConfig } = await import("./tests/integration/appOnlyAuth.mjs");
    const { ConfidentialClientApplication } = await import("@azure/msal-node");
    const graph = await getToken();
    await assertDevTenant(graph);
    const config = getAppOnlyConfig();
    if (!config) throw new Error("ARM needs the integration app (IDEMFLOW_INT_APP_CLIENT_ID / _SECRET in src/gui/.env).");
    const cca = new ConfidentialClientApplication({
      auth: { clientId: config.clientId, authority: `https://login.microsoftonline.com/${config.tenantId}`, clientSecret: config.clientSecret },
    });
    const arm = (await cca.acquireTokenByClientCredential({ scopes: ["https://management.azure.com/.default"] })).accessToken;
    const { tid } = JSON.parse(Buffer.from(arm.split(".")[1], "base64url").toString("utf8"));
    if (tid !== config.tenantId) throw new Error(`TENANT GUARD: ARM token for tenant ${tid}, expected ${config.tenantId}.`);
    return { graph, arm };
  }
  const graph = process.env.TIER_DATA_GRAPH_TOKEN;
  const arm = process.env.TIER_DATA_ARM_TOKEN;
  if (!graph || !arm) throw new Error("Set TIER_DATA_GRAPH_TOKEN and TIER_DATA_ARM_TOKEN, or pass --local or --from-facts.");
  return { graph, arm };
}

const engine = await loadEngine();
const lists = {
  entra: readJson(join(dataDir, "rules", "entra-actions.json")),
  graph: readJson(join(dataDir, "rules", "graph-paths.json")),
  azure: readJson(join(dataDir, "rules", "azure-operations.json")),
};
const exceptions = {
  entra: readJson(join(dataDir, "exceptions", "entra-roles.json")),
  application: readJson(join(dataDir, "exceptions", "application-permissions.json")),
  azure: readJson(join(dataDir, "exceptions", "azure-roles.json")),
};
engine.validateInputs(lists, exceptions);

let facts;
if (args["from-facts"]) {
  facts = readJson(join(args["from-facts"], "facts.json"));
} else {
  const t = await tokens();
  facts = await engine.readTierFacts({ graph: bearerGet(t.graph), arm: bearerGet(t.arm), devx: anonymousGet });
}
if (args["save-facts"]) {
  mkdirSync(args["save-facts"], { recursive: true });
  writeJson(join(args["save-facts"], "facts.json"), facts);
}

const FILES = { entraRoles: "entra-roles.json", applicationPermissions: "application-permissions.json", azureRoles: "azure-roles.json" };
const previous = {};
for (const [key, file] of Object.entries(FILES)) {
  try {
    previous[key] = readJson(join(dataDir, file));
  } catch {
    previous[key] = [];
  }
}
const { report, ...files } = engine.buildTierData(facts, lists, exceptions);
for (const [key, file] of Object.entries(FILES)) writeJson(join(dataDir, file), files[key]);
const summary = engine.summarize(previous, files, report);
if (args.summary) writeFileSync(args.summary, summary);
console.log(
  `generate-tier-data: ${files.entraRoles.length} Entra roles, ${files.applicationPermissions.length} application permissions, ${files.azureRoles.length} Azure roles written.`,
);
