/**
 * Microsoft Fabric / Power BI admin API access for the Access Analyzer's
 * Fabric plane. Read-only: enumerate what one user can reach, never mutate.
 *
 * Two things to know before touching this file:
 *
 * 1. FOURTH token audience. The Power BI Service
 *    (analysis.windows.net/powerbi/api) is its own resource, so the token is
 *    acquired separately. Like ARM and Exchange — and unlike Graph —
 *    interaction uses acquireTokenPopup, never a redirect: a redirect would
 *    discard the in-flight analysis, and a missing admin consent would loop
 *    the page.
 *
 * 2. NO backend relay, unlike Exchange. api.powerbi.com answers CORS preflight
 *    AND real GETs with Access-Control-Allow-Origin, so the browser calls it
 *    directly the way it calls Graph and ARM. Do not add a proxy "for
 *    consistency" — the Exchange relay exists solely because that host sends
 *    no CORS headers, and a relay here would only add an SSRF surface.
 *
 * The caller must hold the Fabric Administrator directory role. Microsoft
 * documents no read-only alternative for these admin endpoints, so a 403 here
 * means a missing ROLE, not a missing consent — which is why FabricApiError
 * carries the status for the resolver to branch on.
 */

import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { FABRIC_ADMIN_SCOPES } from "@/config/authConfig";
import type { ActiveTenantSession } from "@/contexts/TenantContext";

const POWERBI_ADMIN_BASE = "https://api.powerbi.com/v1.0/myorg/admin";

/** Error carrying the HTTP status of a failed Fabric admin API call. */
export class FabricApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /**
     * Power BI's own error code. Load-bearing, not decorative: one status
     * covers several unrelated causes here — a 401 is `UserNotLicensed` when
     * the CALLER holds no Power BI license, and a missing consent otherwise.
     * Those need opposite fixes, so never map on status alone. May be null:
     * the home-cluster 401 exposes only `RequestId`, not `X-PowerBI-Error-Info`
     * (the gateway exposes both), so a null code is itself a signal — the
     * request reached a cluster it should not have.
     */
    public readonly code: string | null = null,
    /**
     * Seconds to wait, from the Retry-After header on a 429. The admin API is
     * capped at 200 requests/hour per tenant, so this is worth surfacing
     * instead of a bare "try again".
     */
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "FabricApiError";
  }
}

/**
 * One item a user can reach, as returned by the artifactAccess admin API.
 *
 * `accessRight` is a plain string rather than a union: its allowed values
 * differ per artifact type (workspaces use Admin/Member/Contributor/Viewer,
 * capacities use Admin/Assign) and Microsoft documents that further values may
 * be added. Narrowing it here would drop rows on the next Fabric release.
 */
export interface ArtifactAccessEntry {
  artifactId: string;
  displayName?: string;
  artifactType?: string;
  accessRight?: string;
}

/**
 * Read one property regardless of its first-letter casing.
 *
 * Not defensive programming for its own sake: Microsoft DOCUMENTS
 * `artifactAccessEntities` but the service actually returns
 * `ArtifactAccessEntities` — while `continuationUri` in the same object is
 * camelCase. Reading only the documented spelling silently yields undefined,
 * which is a 200 OK that collects nothing. Accept both so neither the current
 * behaviour nor a future correction breaks the plane.
 */
function pick<T>(body: Record<string, unknown>, name: string): T | undefined {
  const upper = name[0].toUpperCase() + name.slice(1);
  return (body[name] ?? body[upper]) as T | undefined;
}

/**
 * Point a continuation URL back at the global endpoint.
 *
 * NEVER follow `continuationUri` verbatim. api.powerbi.com is a gateway: it
 * authenticates the delegated token, forwards the call to the tenant's home
 * cluster, and says so on the reply (`Request-Redirected: true`,
 * `Home-Cluster-Uri: https://wabi-<region>-…analysis.windows.net/`). The
 * continuation URL it hands back names that CLUSTER directly — and the cluster
 * does not accept the delegated token, so following it answers 401 with an
 * empty body while the very same token works on the gateway. Microsoft's
 * documented call is `api.powerbi.com/…/artifactAccess?continuationToken=…`,
 * and their sample response only looks equivalent because the sample tenant is
 * not cluster-redirected.
 *
 * The origin is swapped rather than the token re-appended, so Power BI's own
 * percent-encoding survives byte for byte — continuation tokens arrive already
 * encoded (e.g. `LCwsMiwxMDAwMDAsMA%3D%3D`), and re-encoding them would
 * double-escape the padding.
 */
function onGlobalEndpoint(continuationUri: string): string {
  const global = new URL(POWERBI_ADMIN_BASE);
  const next = new URL(continuationUri);
  next.protocol = global.protocol;
  next.host = global.host;
  return next.toString();
}

/**
 * Acquire a delegated token for the Power BI Service resource.
 *
 * Interaction is only allowed on the FIRST acquisition. Paging calls this once
 * per page (see fabricGet), and a popup raised on page 3 has no user activation
 * left — the browser blocks it and MSAL throws, which would end the run with a
 * message about a login prompt that has nothing to do with Fabric. So the loop
 * primes interactively up front, while the admin's click still counts, and
 * every later page refreshes silently or fails cleanly.
 */
async function acquireFabricToken(
  session: ActiveTenantSession,
  { allowInteraction = true }: { allowInteraction?: boolean } = {},
): Promise<string> {
  const { account, instance } = session;
  if (!account) {
    throw new Error(
      `Not signed in to "${session.tenant.displayName}". Open the Tenants page to connect this tenant.`,
    );
  }
  try {
    const res = await instance.acquireTokenSilent({
      scopes: FABRIC_ADMIN_SCOPES,
      account,
    });
    return res.accessToken;
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError && allowInteraction) {
      // Popup, never redirect — see the file header for why.
      const res = await instance.acquireTokenPopup({
        scopes: FABRIC_ADMIN_SCOPES,
        account,
      });
      return res.accessToken;
    }
    throw error;
  }
}

/**
 * Execute one Fabric admin GET, mapping failures to FabricApiError.
 *
 * Takes a token PROVIDER, not a token: paging this endpoint can run through a
 * dozen requests, and holding one string for the whole run means a token that
 * expires mid-run gets rejected on a late page (Power BI answers 403
 * TokenExpired for that — never 401, which on this endpoint means the identity
 * was accepted and then declined). MSAL serves the cached token until it is
 * near expiry and refreshes silently after that, so calling per request costs
 * a cache lookup. Same reasoning as `createNodeGraphFetch` in the harness.
 */
async function fabricGet(
  url: string,
  getToken: () => Promise<string>,
): Promise<Response> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${await getToken()}` },
  });

  if (!response.ok) {
    const raw = (await response.text().catch(() => "")).slice(0, 300);
    let code: string | null = null;
    try {
      code = (JSON.parse(raw) as { error?: { code?: string } }).error?.code ?? null;
    } catch {
      // Not JSON — the header below is then the only diagnosis material.
    }

    // AUTH FAILURES CARRY NO BODY. Power BI answers 401/403 with
    // content-length: 0 and puts the reason in `x-powerbi-error-info`
    // (e.g. InvalidToken) — which it deliberately lists in
    // Access-Control-Expose-Headers, so the browser may read it cross-origin.
    // Reading only the body leaves every auth failure indistinguishable. Same
    // lesson as the Exchange relay; see the Exchange section in CLAUDE.md.
    code = code ?? response.headers.get("x-powerbi-error-info");
    // Power BI exposes RequestId for exactly one purpose: quoting it in a
    // support case. Kept on the message, not on `code`, so it never leaks into
    // the branch logic.
    const requestId = response.headers.get("requestid");

    const retryAfter = Number(response.headers.get("retry-after"));
    throw new FabricApiError(
      response.status,
      [
        `Fabric admin API returned HTTP ${response.status}.`,
        code && `Reason: ${code}.`,
        raw,
        requestId && `Request id: ${requestId}.`,
        // If the browser ever DID follow a cross-origin redirect, it stripped
        // the Authorization header on the hop and the far host saw no
        // credentials. onGlobalEndpoint keeps us on api.powerbi.com so this
        // should never fire — but naming it turns a repeat of the empty-body
        // 401 mystery into one sentence instead of another day of probing.
        response.redirected &&
          `Followed a redirect to ${new URL(response.url).host}, which drops the Authorization header cross-origin.`,
      ]
        .filter(Boolean)
        .join(" "),
      code,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }

  return response;
}

/**
 * Every Fabric / Power BI item one user can access, following the API's
 * `continuationUri` to the last page.
 *
 * Paged by hand rather than through fetchAllPages: that helper follows
 * `@odata.nextLink`, which this API does not emit — it returns an absolute
 * continuationUri instead (the same shape runResourceGraphQuery handles for
 * ARM's $skipToken).
 */
export async function fetchArtifactAccess(
  session: ActiveTenantSession,
  userId: string,
): Promise<{ entries: ArtifactAccessEntry[]; truncatedBy: unknown | null }> {
  // Prime the token now, while the admin's click still counts as user
  // activation, so any consent/login prompt happens once and up front. Every
  // page then refreshes silently — a popup raised mid-loop would be blocked
  // (see acquireFabricToken).
  await acquireFabricToken(session, { allowInteraction: true });
  const getToken = () => acquireFabricToken(session, { allowInteraction: false });

  const entries: ArtifactAccessEntry[] = [];
  let url: string | undefined = `${POWERBI_ADMIN_BASE}/users/${encodeURIComponent(userId)}/artifactAccess`;

  // The service pages by artifact type and returns EMPTY pages in the middle of
  // the run — only a missing continuationUri marks the end, never an empty
  // page. The cap is a safety valve against a service that never stops handing
  // out tokens, not a coverage limit: at 10,000 records per page it sits far
  // beyond any real tenant.
  const PAGE_CAP = 100;
  let page = 0;
  for (; url && page < PAGE_CAP; page++) {
    let body: Record<string, unknown>;
    try {
      const res: Response = await fabricGet(url, getToken);
      body = (await res.json()) as Record<string, unknown>;
    } catch (err) {
      // The FIRST page failing means there is nothing to report, so the caller
      // gets the error. A LATER page failing must not discard the pages that
      // already came back: those rows are just as true as before, and the
      // workspace and capacity rows — the ones that describe a user's standing
      // in the platform — arrive early. Losing them because a semantic-model
      // page hiccuped turns a partial read into a total outage.
      if (page === 0) throw err;
      return { entries, truncatedBy: err };
    }
    entries.push(...(pick<ArtifactAccessEntry[]>(body, "artifactAccessEntities") ?? []));
    const next = pick<string>(body, "continuationUri");
    // Guard the type: a non-string continuationUri fed to fetch() would
    // stringify to "[object Object]", resolve against the SPA's own origin,
    // and Vite's catch-all would answer index.html with 200 — a truncation
    // reported, confusingly, as a JSON parse error. Treat anything but a
    // string as the end of the run.
    url = typeof next === "string" ? onGlobalEndpoint(next) : undefined;
  }

  // Ending with `url` still set means the cap stopped the loop, not the
  // service. Reporting that as a complete read is the very silent-truncation
  // the cap exists to bound — hand back a marker so the caller can say so.
  return {
    entries,
    truncatedBy:
      url && page >= PAGE_CAP
        ? new Error(`Stopped after ${PAGE_CAP} pages; the result may be incomplete.`)
        : null,
  };
}
