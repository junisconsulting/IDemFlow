import type { AccountInfo, IPublicClientApplication } from "@azure/msal-browser";
import { getAuthConfig } from "@/config/runtimeConfig";

/**
 * Backend calls to this instance's gated `/api` routes.
 *
 * The Express backend checks the home-tenant ID token on every `/api` route
 * but the three public ones (see auth-gate.cjs), and on the admin app's
 * routes also the role the route needs (IDemFlow Operator for the stores,
 * IDemFlow Admin for the instance settings). This module attaches that token; hiding the Settings navigation
 * is cosmetic, this is the part that carries the proof. A role refusal is not
 * retried with a fresh token: its sentence tells the user to sign out and back
 * in, which is what brings new role claims.
 *
 * The MSAL instance is registered from main.tsx rather than read through
 * React context, so plain modules and hooks can both use `adminFetch` without
 * any provider plumbing. It is the page's one root instance — the admin
 * client, or the self-service client on `/me` — so the ID token sent is
 * always the one of the audience the shell's routes check.
 */

/** Header name — mirrored in auth-gate.cjs (ID_TOKEN_HEADER). */
const ID_TOKEN_HEADER = "X-IdemFlow-Id-Token";

let msalInstance: IPublicClientApplication | null = null;

/**
 * The signed-in HOME-tenant account, out of every account MSAL knows.
 *
 * Not `accounts[0]`. TenantContext gives each connected tenant its own
 * PublicClientApplication, and they all share one sessionStorage cache on one
 * origin — MSAL's account cache keys are not scoped by client id, so
 * `getAllAccounts()` returns connected-tenant accounts too, in no guaranteed order.
 * Picking the first one lets a connected tenant's Global Administrator claim decide
 * what the home instance shows, and hides Settings from a real IDemFlow admin as
 * soon as they connect a second tenant.
 *
 * Among several home accounts it takes the one THIS client holds an ID token
 * for: the admin and self-service clients share one account list, in sign-in
 * order, so a tab signed in to one shell as an admin account and to the other
 * as an Office account holds both, and the first may be the other client's.
 *
 * Exported because the UI check (useIsIdemflowAdmin) has to judge the same account
 * this module sends a token for — otherwise the page and the backend disagree.
 */
export function homeAccount(accounts: AccountInfo[]): AccountInfo | undefined {
  const { tenantId } = getAuthConfig();
  const home = accounts.filter((a) => a.tenantId === tenantId);
  return home.find((a) => a.idTokenClaims) ?? home[0];
}

/**
 * The home account, but only once THIS page's MSAL client holds its own ID
 * token for it — what AuthGuard and LoginButton count as signed in.
 *
 * The admin and the self-service client share one account cache per origin
 * but keep ID tokens per client id, and `getAllAccounts()` fills
 * `idTokenClaims` from the calling client's token only. An account another
 * client signed in has none here; counting it would render a shell whose
 * backend calls carry no ID token and answer 401 (decision 40).
 */
export function signedInAccount(accounts: AccountInfo[]): AccountInfo | undefined {
  const account = homeAccount(accounts);
  return account?.idTokenClaims ? account : undefined;
}

/** Called once during bootstrap, before the app renders. */
export function registerMsalInstance(instance: IPublicClientApplication): void {
  msalInstance = instance;
}

/**
 * Current home-tenant ID token, refreshed through MSAL when the cached one has
 * expired or is about to. Returns an empty string when nobody is signed in —
 * the backend then answers 401, which is the correct outcome.
 */
async function getIdToken(): Promise<string> {
  if (!msalInstance) return "";
  const account = homeAccount(msalInstance.getAllAccounts());
  if (!account) return "";
  try {
    // User.Read is the base sign-in scope — always consented, so this is a
    // cache hit that only goes to the network when the token has expired.
    const request = { scopes: ["User.Read"], account };
    let result = await msalInstance.acquireTokenSilent(request);
    // MSAL judges that cache hit by the ACCESS token's lifetime only (checked
    // in msal-common 14.16); the ID token (~1 h) can run out first, and the
    // backend gates answer an expired one with 401. Renew it once.
    const exp = (result.idTokenClaims as { exp?: unknown }).exp;
    // Renewed when it has less than 5 minutes left.
    if (typeof exp === "number" && exp * 1000 - Date.now() < 5 * 60 * 1000) {
      result = await msalInstance.acquireTokenSilent({ ...request, forceRefresh: true });
    }
    return result.idToken;
  } catch {
    // Silent renewal needs interaction — fall back to the cached token and let
    // the backend judge it rather than pulling the admin into a redirect from
    // inside a save.
    return account.idToken ?? "";
  }
}

/**
 * `fetch` with the IDemFlow-Admin proof attached. Same signature as fetch.
 * Only this instance's own `/api/` routes: the ID token proves who the admin
 * is, so an absolute or protocol-relative URL (`//host/…`) would hand it to
 * another origin. Refused before a token is even read.
 */
export async function adminFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  if (!url.startsWith("/api/")) {
    throw new Error(`adminFetch only calls this instance's /api/ routes, not "${url}".`);
  }
  const idToken = await getIdToken();
  return fetch(url, {
    ...init,
    headers: {
      ...init.headers,
      ...(idToken ? { [ID_TOKEN_HEADER]: idToken } : {}),
    },
  });
}

/**
 * Why a backend call failed, in the backend's own words. The gate names its
 * reason (the missing role, a rejected sign-in token), and those need
 * different fixes, so a bare status code would send the admin looking in the
 * wrong place.
 */
export async function refusalMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `Backend returned ${res.status}`;
}
