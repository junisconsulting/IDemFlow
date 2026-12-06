/**
 * Delegated auth for integration tests against the DEV tenant.
 *
 * Uses @azure/msal-node with the device code flow: the first run is
 * interactive (`npm run test:integration:login` prints a code to enter at
 * https://microsoft.com/devicelogin), afterwards the persisted token cache
 * (refresh token) keeps runs silent for weeks.
 *
 * Plain ESM (.mjs) so it runs both standalone (login/cleanup scripts) and
 * inside Vitest suites. Never imported by the app bundle.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Named import (not default): @azure/msal-node is CommonJS, and Vite's
// module runner — unlike plain Node — does not synthesize a default export.
import { PublicClientApplication } from "@azure/msal-node";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// src/gui/ — the token cache sits next to package.json and is gitignored.
const GUI_ROOT = path.resolve(__dirname, "../..");
const CACHE_PATH = path.join(GUI_ROOT, ".integration-token-cache.json");
const ENV_PATH = path.join(GUI_ROOT, ".env");

/**
 * Delegated scopes requested at sign-in — the union of what all suites
 * need, so one consented session serves every test. Keep least-privilege:
 * only add a scope here when a suite actually uses it.
 */
export const INTEGRATION_SCOPES = [
  "User.ReadWrite.All",        // seed users, guest lifecycle dry-runs
  "Group.ReadWrite.All",       // naming-convention group lifecycle
  "Application.ReadWrite.All", // app-reg fixtures / sweeper
  "Device.Read.All",           // device read suites
  "Policy.Read.All",           // baseline verify (CA / auth policies)
  "Policy.Read.PermissionGrant", // custom-role consent tier: app consent policies (Policy.Read.All answers 403)
  "AuditLog.Read.All",         // signInActivity in automation queries
  "UserAuthenticationMethod.Read.All", // admin accounts' sign-in methods (ADR 0028); read only
  "Organization.Read.All",     // tenant guard + default-domain lookup
  "Directory.Read.All",        // user-access: roleAssignments + transitiveMemberOf reads
  "RoleManagement.Read.Directory", // user-access: PIM schedule-instance reads (P2)
  "RoleManagement.Read.Exchange",  // user-access: Exchange Online RBAC probe/reads (beta)
  // api-permissions: the ONLY write suite. These two are the reason that suite
  // creates a credential-less fixture and deletes it in afterAll — with them
  // the test session can grant real permissions to a real principal.
  // AppRoleAssignment.ReadWrite.All is T0 by this repo's own tiering table.
  "AppRoleAssignment.ReadWrite.All",
  "DelegatedPermissionGrant.ReadWrite.All",
];

/**
 * Minimal .env reader for the IDEMFLOW_INT_* vars. Deliberately not dotenv:
 * the backend has no dotenv dependency and we only need two keys.
 * Real environment variables always win over .env values.
 */
function loadIntegrationEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  for (const line of fs.readFileSync(ENV_PATH, "utf8").split("\n")) {
    const m = line.match(/^(IDEMFLOW_INT_[A-Z_]+)\s*=\s*"?([^"\r]*)"?\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/** Resolve tenant + client id of the dedicated integration-test app registration. */
export function getIntegrationConfig() {
  loadIntegrationEnv();
  const tenantId = process.env.IDEMFLOW_INT_TENANT_ID;
  const clientId = process.env.IDEMFLOW_INT_CLIENT_ID;
  if (!tenantId || !clientId) {
    throw new Error(
      "Integration tests are not configured. Set IDEMFLOW_INT_TENANT_ID and " +
        "IDEMFLOW_INT_CLIENT_ID (DEV tenant + dedicated test app registration) " +
        "in src/gui/.env or the environment. See src/gui/.env.example.",
    );
  }
  return { tenantId, clientId };
}

/**
 * MSAL cache plugin persisting the token cache (incl. refresh token) to a
 * gitignored file so only the very first run is interactive.
 */
const cachePlugin = {
  beforeCacheAccess: async (ctx) => {
    if (fs.existsSync(CACHE_PATH)) {
      ctx.tokenCache.deserialize(fs.readFileSync(CACHE_PATH, "utf8"));
    }
  },
  afterCacheAccess: async (ctx) => {
    if (ctx.cacheHasChanged) {
      fs.writeFileSync(CACHE_PATH, ctx.tokenCache.serialize(), { mode: 0o600 });
    }
  },
};

let pcaSingleton = null;

/** Lazily build the MSAL public client bound to the DEV tenant. */
function getPca() {
  if (!pcaSingleton) {
    const { tenantId, clientId } = getIntegrationConfig();
    pcaSingleton = new PublicClientApplication({
      auth: {
        clientId,
        authority: `https://login.microsoftonline.com/${tenantId}`,
      },
      cache: { cachePlugin },
    });
  }
  return pcaSingleton;
}

/**
 * Acquire a delegated Graph access token.
 *
 * Silent-first from the persisted cache. The interactive device code flow
 * only runs when `allowDeviceCode` is true (the login script) — test runs
 * fail fast with a pointer to `npm run test:integration:login` instead of
 * hanging on an unnoticed device-code prompt.
 */
export async function getToken({ allowDeviceCode = false } = {}) {
  const pca = getPca();
  const accounts = await pca.getTokenCache().getAllAccounts();

  if (accounts.length > 0) {
    try {
      const result = await pca.acquireTokenSilent({
        account: accounts[0],
        scopes: INTEGRATION_SCOPES,
      });
      return result.accessToken;
    } catch {
      // Fall through: cache expired/revoked — needs interactive login again.
    }
  }

  if (!allowDeviceCode) {
    throw new Error(
      "No cached DEV-tenant session. Run `npm run test:integration:login` " +
        "once to sign in via device code, then re-run the tests.",
    );
  }

  const result = await pca.acquireTokenByDeviceCode({
    scopes: INTEGRATION_SCOPES,
    // MSAL hands us the "go to https://microsoft.com/devicelogin and enter
    // code XXX" message — print it verbatim for the admin.
    deviceCodeCallback: (info) => console.log(`\n${info.message}\n`),
  });
  return result.accessToken;
}

/** Signed-in account (or null) — used by the login script's output. */
export async function getAccount() {
  const accounts = await getPca().getTokenCache().getAllAccounts();
  return accounts[0] ?? null;
}

/**
 * Assert that the signed-in session belongs to the configured DEV tenant,
 * and — when IDEMFLOW_INT_EXPECTED_UPN is set — to that dedicated test
 * account, so a real admin's session never drives the suites.
 * Every entry point that can MUTATE tenant state (test guard, sweeper)
 * must call this before its first write — it is the trust boundary that
 * keeps these tools away from production tenants.
 */
export async function assertDevTenant(token) {
  const { tenantId } = getIntegrationConfig();
  const res = await fetch(
    "https://graph.microsoft.com/v1.0/organization?$select=id,displayName",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    throw new Error(`Tenant guard: Graph /organization failed with HTTP ${res.status}`);
  }
  const org = (await res.json()).value?.[0];
  if (!org || org.id !== tenantId) {
    throw new Error(
      `TENANT GUARD: signed into tenant ${org?.id} ("${org?.displayName}") ` +
        `but IDEMFLOW_INT_TENANT_ID=${tenantId}. Refusing to run. ` +
        `Delete src/gui/.integration-token-cache.json and sign in to the DEV tenant.`,
    );
  }
  const expectedUpn = process.env.IDEMFLOW_INT_EXPECTED_UPN?.trim();
  if (expectedUpn) {
    const meRes = await fetch("https://graph.microsoft.com/v1.0/me?$select=userPrincipalName", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!meRes.ok) {
      throw new Error(`Account guard: Graph /me failed with HTTP ${meRes.status}`);
    }
    const upn = (await meRes.json()).userPrincipalName;
    if (upn?.toLowerCase() !== expectedUpn.toLowerCase()) {
      throw new Error(
        `ACCOUNT GUARD: signed in as ${upn} but IDEMFLOW_INT_EXPECTED_UPN=${expectedUpn}. ` +
          `Refusing to run. Delete src/gui/.integration-token-cache.json and sign in with that account.`,
      );
    }
  }
  return org;
}
