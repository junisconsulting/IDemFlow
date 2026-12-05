import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey, useTenantContext } from "@/contexts/TenantContext";
import { CLOUDS } from "@/config/clouds";
import { APP_PROXY_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { runPool } from "@/lib/concurrency/runPool";
import type { AppProxyApp, GraphOnPremisesPublishing } from "@/types/appProxyApp";

/**
 * Service principals carrying this tag are Application Proxy apps. Microsoft's
 * own "list all App Proxy apps" sample filters on exactly this tag; there is
 * no other tenant-wide discriminator — the publishing block lives on the
 * application object and cannot be filtered on.
 */
const APP_PROXY_TAG = "WindowsAzureActiveDirectoryOnPremApp";

/** Concurrent per-app publishing reads — Graph's batch size, comfortably under throttling. */
const CONCURRENCY = 20;

// ── Raw Graph API shapes ────────────────────────────────────────────────

interface GraphServicePrincipal {
  id: string;
  appId: string;
  displayName: string | null;
  accountEnabled: boolean;
  appRoleAssignmentRequired: boolean;
}

// ── Core fetch logic ────────────────────────────────────────────────────

/**
 * Three reads, because Graph splits the facts across two objects and only
 * one addressing form can project the publishing block (platform fact in
 * root CLAUDE.md; tripwired in tests/integration/app-proxy.int.test.ts):
 *
 * 1. Tag-filtered service principals — sign-in switch + assignment
 *    requirement, one list call.
 * 2. One paged v1.0 application listing joins appId → application OBJECT
 *    id (the same join Microsoft's own App Proxy listing sample performs).
 * 3. Per app, `GET /beta/applications/{objectId}?$select=onPremisesPublishing`.
 */
async function fetchAppProxyApps(
  graphFetch: GraphFetchFn,
  betaBase: string
): Promise<AppProxyApp[]> {
  const servicePrincipals = await fetchAllPages<GraphServicePrincipal>(
    graphFetch,
    `/servicePrincipals?$filter=tags/any(t:t eq '${APP_PROXY_TAG}')&$count=true` +
      "&$select=id,appId,displayName,accountEnabled,appRoleAssignmentRequired&$top=999",
    APP_PROXY_READ_SCOPES,
    { ConsistencyLevel: "eventual" }
  );
  if (servicePrincipals.length === 0) return [];

  // Step 2: appId → application object id, as ONE paged listing instead of a
  // per-app lookup — fewer requests, and it stays off the beta alternate-key
  // surface where the onPremisesPublishing $select quirk lives. An appId
  // missing from the map = no readable application object; the row survives
  // with status "Unknown".
  const appObjectIds = new Map<string, string>();
  const applications = await fetchAllPages<{ id: string; appId: string }>(
    graphFetch,
    "/applications?$select=id,appId&$top=999",
    APP_PROXY_READ_SCOPES
  );
  for (const app of applications) appObjectIds.set(app.appId, app.id);

  const rows: AppProxyApp[] = new Array(servicePrincipals.length);
  await runPool(servicePrincipals, CONCURRENCY, async (sp, index) => {
    const appObjectId = appObjectIds.get(sp.appId) ?? null;
    let publishing: GraphOnPremisesPublishing | null = null;

    // Step 3: the publishing block. Addressing MUST be by object id — the
    // alternate-key form 404s whenever onPremisesPublishing is in the
    // $select (only that property; other properties work fine there).
    // A 404 here means "no App Proxy configuration (or Application Proxy
    // not enabled for the tenant)" — Graph's own error text says so, never
    // "app missing" — and renders as status "Not configured". Anything else
    // (403, 429, 5xx) fails the page: a half-filled table would look
    // complete.
    // shortcut: no per-row diagnostics panel — add the SCIM-style
    // ApiDiagnosticsPanel if partial failures show up in practice.
    if (appObjectId) {
      try {
        const resp = await graphFetch(
          `${betaBase}/applications/${appObjectId}?$select=onPremisesPublishing`,
          { scopes: APP_PROXY_READ_SCOPES }
        );
        const app = (await resp.json()) as {
          onPremisesPublishing?: GraphOnPremisesPublishing | null;
        };
        publishing = app.onPremisesPublishing ?? null;
      } catch (err) {
        if (!(err instanceof GraphApiError && err.status === 404)) throw err;
      }
    }

    rows[index] = {
      spId: sp.id,
      appId: sp.appId,
      appObjectId,
      // A nameless SP still needs a label above its appId (UX rule 1).
      displayName: sp.displayName ?? "(unnamed)",
      accountEnabled: sp.accountEnabled,
      assignmentRequired: sp.appRoleAssignmentRequired,
      publishing,
    };
  });
  return rows;
}

// ── React Query hook ────────────────────────────────────────────────────

/**
 * Lists every application published through Application Proxy in the
 * active tenant, joined with its publishing configuration.
 *
 * Loads ONCE per tenant and session (staleTime: Infinity) — the publishing
 * step costs one Graph request per App Proxy app. Refresh is the manual
 * button, same contract as the SCIM and Enterprise Apps pages.
 */
export function useAppProxyApps() {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();
  const { activeTenant } = useTenantContext();

  // onPremisesPublishing exists only on /beta — resolve the beta host for the
  // active tenant's cloud (a relative path would go to the v1.0 base).
  const betaBase = CLOUDS[activeTenant?.cloud ?? "global"].graphBetaUrl;

  // Tenant-scoped key: each connected tenant keeps its own cached snapshot
  const queryKey = useMemo(() => ["appProxyApps", tenantKey] as const, [tenantKey]);

  const { data, isLoading, isRefetching, error, dataUpdatedAt } = useQuery({
    queryKey,
    queryFn: () => fetchAppProxyApps(graphFetch, betaBase),
    staleTime: Infinity,
    gcTime: Infinity,
    // No placeholderData: on a tenant switch it would show the OLD tenant's
    // apps as if they were current.
  });

  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  return {
    apps: data ?? [],
    isLoading,
    isRefetching,
    error: error ? getErrorMessage(error) : null,
    dataUpdatedAt,
    refetch,
  };
}
