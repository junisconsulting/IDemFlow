/**
 * Node-side GraphFetch adapter.
 *
 * Produces a function with the exact `GraphFetch` shape the app's engine
 * code accepts (`verifyPosture`, `fetchAllPages`, …), but backed by a
 * plain token provider instead of MSAL browser. Two callers: the
 * backend's scheduled drift report (bundled into dist-server/baselines.cjs
 * with an app-only backend token) and the integration tests (msal-node
 * device-code session).
 *
 * Mirrors `executeGraphFetch` behavior: relative endpoints get the Graph
 * base URL, absolute `@odata.nextLink` URLs pass through, and non-OK
 * responses throw `GraphApiError` so the app's error mapping applies. It
 * lives in `src/` rather than `tests/` for that last reason: "missing"
 * detection is `instanceof GraphApiError`, so the adapter has to sit in
 * the same bundle as the engine — and `tests/` never enters the image.
 */
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch, GraphFetchOptions } from "@/lib/graph/executeGraphFetch";
import type { GraphErrorResponse } from "@/types/graph";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
// Global cloud only, like GRAPH_BASE (backlog P33).
const GRAPH_BETA = "https://graph.microsoft.com/beta";

/** Tries per request, the first one included */
const MAX_ATTEMPTS = 3;
/** Upper bound for one wait — the scheduler runs automations one after another */
const MAX_RETRY_WAIT_MS = 30_000;
/** Wait when Graph throttles without saying for how long */
const DEFAULT_RETRY_WAIT_MS = 2_000;

/**
 * Whether a failed request is worth repeating. 429 means Graph did not
 * process the request, so repeating it cannot apply a write twice. A
 * 503/504 can arrive after a write already went through, so only reads
 * are repeated on those.
 */
function isRetryable(status: number, method: string): boolean {
  if (status === 429) return true;
  return (status === 503 || status === 504) && method === "GET";
}

/** How long to wait before the next try: Graph's Retry-After, capped */
function retryDelayMs(response: Response): number {
  const seconds = Number(response.headers.get("Retry-After"));
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
  }
  return DEFAULT_RETRY_WAIT_MS;
}

/**
 * Bind a GraphFetch to a token provider. Taking a provider (not a raw
 * token) keeps long runs robust against token expiry — msal-node serves
 * cached tokens until near expiry, then refreshes silently.
 */
export function createNodeGraphFetch(
  getAccessToken: () => Promise<string>,
): GraphFetch {
  return async (endpoint: string, options?: GraphFetchOptions) => {
    // The app's engine passes `scopes` for MSAL — irrelevant here: the
    // token already carries whatever was consented to its identity.
    // `retryThrottled` is the browser engine's flag; this adapter keeps its
    // own retry rule (backlog R15), so it is dropped before fetch(), as is
    // `interactive`: a Node token provider never prompts.
    const {
      scopes: _scopes,
      retryThrottled: _retryThrottled,
      interactive: _interactive,
      beta = false,
      headers = {},
      ...fetchOptions
    } = options ?? {};
    const url = endpoint.startsWith("https://")
      ? endpoint
      : `${beta ? GRAPH_BETA : GRAPH_BASE}${endpoint}`;
    const method = (fetchOptions.method ?? "GET").toUpperCase();

    for (let attempt = 1; ; attempt++) {
      const response = await fetch(url, {
        ...fetchOptions,
        headers: {
          Authorization: `Bearer ${await getAccessToken()}`,
          "Content-Type": "application/json",
          // Node sends `Accept-Language: *` when the header is absent, and
          // Graph's PIM endpoints reject that outright — the real error is
          // replaced by a bare "400 UnknownError", which reads as a broken
          // request rather than the licence or permission problem it
          // usually is. Verified live 2026-09-21: the same call answers
          // "400 AadPremiumLicenseRequired" once a real locale is sent.
          // Listed before ...headers so a caller can still override it.
          "Accept-Language": "en-US",
          ...headers,
        },
      });

      if (response.ok) return response;

      if (attempt < MAX_ATTEMPTS && isRetryable(response.status, method)) {
        // Release the connection before waiting — an unread body holds it.
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs(response)));
        continue;
      }

      let errorBody: GraphErrorResponse | null = null;
      try {
        errorBody = await response.json();
      } catch {
        // Non-JSON error body — keep null, GraphApiError carries the status.
      }
      throw new GraphApiError(response.status, errorBody);
    }
  };
}
