/**
 * App-only auth for the integration suites of the backend automations.
 *
 * The scheduled drift report and Permission Watch run with the backend's
 * own identity, so their permission sets can only be proven with an
 * app-only token: client credentials of a DEDICATED DEV-tenant app
 * registration holding exactly that automation's application permissions —
 * one registration per automation, selected by env prefix
 * (`IDEMFLOW_INT_APP_*` for the drift report, `IDEMFLOW_INT_WATCH_APP_*`
 * for Permission Watch). Deliberately separate from
 * auth.mjs — the delegated session, INTEGRATION_SCOPES and the tenant
 * guard stay untouched, and the token lives in memory only (no cache file:
 * a client-credentials token needs no refresh token to persist).
 *
 * Opt-in: without `<prefix>_CLIENT_ID` / `<prefix>_CLIENT_SECRET` the suite
 * skips visibly. Do not name that app registration `zz-inttest-*`
 * — the cleanup sweeper deletes everything with that prefix.
 */
// Named import (not default): @azure/msal-node is CommonJS, see auth.mjs.
import { ConfidentialClientApplication } from "@azure/msal-node";
import { getIntegrationConfig } from "./auth.mjs";

/**
 * The app-only credentials, or null when the suite is not configured.
 * getIntegrationConfig() also loads the IDEMFLOW_INT_* keys from .env.
 */
export function getAppOnlyConfig(prefix = "IDEMFLOW_INT_APP") {
  const { tenantId } = getIntegrationConfig();
  const clientId = process.env[`${prefix}_CLIENT_ID`];
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`];
  if (!clientId || !clientSecret) return null;
  return { tenantId, clientId, clientSecret };
}

/** One confidential client per app registration (env prefix). */
const clients = new Map();

/**
 * Acquire an app-only Microsoft Graph token for the DEV tenant.
 *
 * Tenant guard for this path: the token's `tid` must equal
 * IDEMFLOW_INT_TENANT_ID. auth.mjs checks the tenant through
 * GET /organization, which Microsoft documents as needing Organization.Read.All;
 * the guard must not rest on the report's permissions answering it anyway.
 */
export async function getAppOnlyToken(prefix = "IDEMFLOW_INT_APP") {
  const config = getAppOnlyConfig(prefix);
  if (!config) {
    throw new Error(
      `App-only integration tests are not configured. Set ${prefix}_CLIENT_ID ` +
        `and ${prefix}_CLIENT_SECRET in src/gui/.env (see .env.example).`,
    );
  }
  if (!clients.has(prefix)) {
    clients.set(
      prefix,
      new ConfidentialClientApplication({
        auth: {
          clientId: config.clientId,
          authority: `https://login.microsoftonline.com/${config.tenantId}`,
          clientSecret: config.clientSecret,
        },
      }),
    );
  }
  const client = clients.get(prefix);
  const result = await client.acquireTokenByClientCredential({
    scopes: ["https://graph.microsoft.com/.default"],
  });
  const token = result?.accessToken;
  if (!token) throw new Error("App-only token request returned no access token.");

  const { tid } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  if (tid !== config.tenantId) {
    throw new Error(
      `TENANT GUARD: app-only token was issued for tenant ${tid} but ` +
        `IDEMFLOW_INT_TENANT_ID=${config.tenantId}. Refusing to run.`,
    );
  }
  return token;
}
