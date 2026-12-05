import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { ADMIN_ACCOUNT_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError } from "@/lib/errors";
import type { ActiveTenantSession } from "@/contexts/TenantContext";
import type { GraphErrorResponse } from "@/types/graph";
import { MAX_THROTTLE_WAIT_MS, throttleDelayMs } from "@/lib/graph/throttle";
import { noteRedirectScopes } from "@/lib/redirectFailure";

/** Options accepted by a Graph fetch — `RequestInit` plus MSAL scopes. */
export interface GraphFetchOptions extends Omit<RequestInit, "headers"> {
  headers?: Record<string, string>;
  scopes?: string[];
  /**
   * Opt a POST that only READS into the 429 retry — a JSON batch of GETs,
   * `/directoryObjects/getByIds`. GETs are retried without it; any other
   * method ignores it. Never set it on a write: a write goes out once per
   * admin action.
   */
  retryThrottled?: boolean;
  /**
   * `false` makes a token that needs sign-in or consent fail with MSAL's
   * InteractionRequiredAuthError instead of redirecting or opening a popup.
   * For reads the admin did not click for (a tooltip), which must never navigate.
   */
  interactive?: boolean;
  /** Resolve a relative endpoint against Graph beta of the session's cloud instead of v1.0. */
  beta?: boolean;
}

/**
 * A bound Graph fetch function: relative endpoint (or absolute
 * `@odata.nextLink`) + options → `Response`. This is the exact shape
 * `useGraphFetch` returns, and the shape the verify/apply engine
 * functions accept.
 */
export type GraphFetch = (
  endpoint: string,
  options?: GraphFetchOptions,
) => Promise<Response>;

/** Retries of a throttled (429) request before the error reaches the caller. */
const MAX_THROTTLE_RETRIES = 3;

/**
 * Execute one Microsoft Graph request against an already-resolved
 * tenant session.
 *
 * `useGraphFetch` binds it to the *active* tenant's session; modules
 * that already hold a resolved session call it directly.
 *
 * All interactive Graph access is DELEGATED: the signed-in admin's own
 * Entra role is the authorization boundary (Area A). The home tenant
 * falls back to a full-page redirect on `InteractionRequiredAuthError`;
 * additional tenants use a popup, because only the home instance (the
 * one main.tsx hands to MsalProvider) processes a redirect response —
 * an additional tenant's instance is created on demand and never would.
 *
 * A throttled READ (429) is retried up to MAX_THROTTLE_RETRIES times: every
 * GET, and a POST whose caller declares it a read (`retryThrottled`). A write
 * is never repeated here — it fails on the first 429 exactly as the admin
 * started it, so this layer never sends a write later than, or more often
 * than, the action that caused it. 5xx is never retried. The global
 * QueryClient does not retry a 429 on top (App.tsx).
 */
export async function executeGraphFetch(
  session: ActiveTenantSession,
  endpoint: string,
  options?: GraphFetchOptions,
): Promise<Response> {
  const { account } = session;
  if (!account) {
    // The home tenant is guarded by <AuthGuard>, so a missing account
    // here always means an additional tenant not signed into yet.
    throw new Error(
      `Not signed in to "${session.tenant.displayName}". ` +
        `Open the Tenants page to connect this tenant.`,
    );
  }

  const {
    scopes = ADMIN_ACCOUNT_READ_SCOPES,
    headers = {},
    retryThrottled = false,
    interactive = true,
    beta = false,
    ...fetchOptions
  } = options ?? {};
  // Only reads are retried (see above): a GET, or a POST declared a read.
  // The opt-in is honoured for POST only — a PATCH/PUT/DELETE carrying it by
  // mistake is still sent exactly once.
  const method = (fetchOptions.method ?? "GET").toUpperCase();
  const retryable = method === "GET" || (method === "POST" && retryThrottled);

  // Acquire a token silently, fall back to interactive auth when MSAL
  // signals that user interaction is required.
  let accessToken: string;
  try {
    const tokenResponse = await session.instance.acquireTokenSilent({
      scopes,
      account,
    });
    accessToken = tokenResponse.accessToken;
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError) {
      if (!interactive) throw error;
      if (session.isHome) {
        // Redirect reloads the page — execution stops here. A refused return is shown by the shell.
        noteRedirectScopes(scopes);
        await session.instance.acquireTokenRedirect({ scopes, account });
        // Return a never-resolving promise since we're redirecting.
        return new Promise<Response>(() => {});
      }
      // Additional tenants use a popup — only the home instance processes
      // a redirect response.
      const popup = await session.instance.acquireTokenPopup({
        scopes,
        account,
      });
      accessToken = popup.accessToken;
    } else {
      throw error;
    }
  }

  // Handle both relative endpoints (/users) and absolute nextLink URLs.
  // The base URL is the session tenant's cloud-specific Graph endpoint
  // (Azure Global vs. Azure China).
  const url = endpoint.startsWith("https://")
    ? endpoint
    : `${beta ? session.graphBetaUrl : session.graphBaseUrl}${endpoint}`;

  // One token covers every attempt: MSAL only hands out a cached token with
  // at least 5 minutes left, far more than the retries can take — and a
  // re-acquire after a sleep could need a popup with no user gesture.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      ...fetchOptions,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...headers,
      },
    });

    if (response.status === 429 && retryable && attempt < MAX_THROTTLE_RETRIES) {
      const delayMs = throttleDelayMs(response.headers.get("Retry-After"), attempt);
      if (delayMs <= MAX_THROTTLE_WAIT_MS) {
        void response.body?.cancel(); // release the discarded response now
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
    }

    if (!response.ok) {
      let errorBody: GraphErrorResponse | null = null;
      try {
        errorBody = await response.json();
      } catch {
        // Response body might not be valid JSON
      }
      throw new GraphApiError(response.status, errorBody);
    }

    return response;
  }
}
