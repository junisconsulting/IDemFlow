import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { toAppOwners, useEnterpriseApps } from "@/hooks/useEnterpriseApps";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { getErrorMessage } from "@/lib/errors";
import { forgetDisabledSince } from "@/lib/lifecycle/disabledSince";
import { forgetCredentialChecks } from "@/lib/access/resolvers/credentials";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { EXPAND_CAP, graphBatch, readFullCollections } from "@/lib/graph/graphBatch";
import {
  activityOf,
  fetchAppSignInActivity,
  type AppActivitySnapshot,
} from "@/lib/graph/appSignInActivity";
import { APP_READ_SCOPES } from "@/config/authConfig";
import { buildCredentials } from "@/lib/apps/credentials";
import { tierForPermission } from "@/lib/apps/apiPermissions";
import type {
  GraphKeyCredential,
  GraphPasswordCredential,
  GraphFederatedIdentityCredential,
} from "@/lib/apps/credentials";
import { grantedByAppId, grantedPermissionsOf } from "@/types/appRegistration";
import type {
  AppRegistration,
  AppRegistrationStatus,
  AppOwner,
  AppPermission,
} from "@/types/appRegistration";

// ── Raw Graph API shapes ────────────────────────────────────────────────

interface GraphResourceAccess {
  id: string;
  type: "Role" | "Scope";
}

interface GraphRequiredResourceAccess {
  resourceAppId: string;
  resourceAccess: GraphResourceAccess[];
}

interface GraphApplicationObject {
  id: string;
  appId: string;
  displayName: string;
  createdDateTime: string | null;
  signInAudience: string | null;
  tags: string[];
  notes: string | null;
  /** CMDB reference (team contact in the service or asset management database) */
  serviceManagementReference?: string | null;
  /** Beta-only: true if the app registration has been disabled via PATCH */
  isDisabled?: boolean;
  web?: { homePageUrl?: string | null };
  keyCredentials: GraphKeyCredential[];
  passwordCredentials: GraphPasswordCredential[];
  requiredResourceAccess: GraphRequiredResourceAccess[];
  federatedIdentityCredentials?: GraphFederatedIdentityCredential[];
}

/** Soft-deleted application object returned by the deletedItems endpoint */
interface GraphDeletedApplication {
  id: string;
  appId: string;
  displayName: string;
  createdDateTime: string | null;
  signInAudience: string | null;
  tags?: string[];
  notes?: string | null;
  serviceManagementReference?: string | null;
  deletedDateTime: string | null;
}

interface GraphOwner {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
}

interface GraphAppRole {
  id: string;
  value: string;
}

interface GraphOAuth2PermissionScope {
  id: string;
  value: string;
}

interface GraphResourceServicePrincipal {
  id: string;
  displayName: string;
  appRoles: GraphAppRole[];
  oauth2PermissionScopes: GraphOAuth2PermissionScope[];
}

// ── Helper functions ────────────────────────────────────────────────────

/**
 * Build permission lookup by resolving resource service principals.
 * Maps resourceAppId → { displayName, roles: Map<guid,name>, scopes: Map<guid,name> }
 *
 * Best-effort: a resource that cannot be read keeps its GUIDs (and its appId
 * as the resource name) — the permission row stays, only unnamed.
 */
async function buildPermissionLookup(
  graphFetch: GraphFetchFn,
  resourceAppIds: Set<string>
): Promise<Map<string, { displayName: string; roles: Map<string, string>; scopes: Map<string, string> }>> {
  const lookup = new Map<string, { displayName: string; roles: Map<string, string>; scopes: Map<string, string> }>();
  try {
    const results = await graphBatch(
      graphFetch,
      [...resourceAppIds].map((resourceAppId) => ({
        id: resourceAppId,
        url: `/servicePrincipals?$filter=appId eq '${resourceAppId}'&$select=id,displayName,appRoles,oauth2PermissionScopes&$top=1`,
      })),
      APP_READ_SCOPES
    );
    for (const [resourceAppId, res] of results) {
      const sp = res.status === 200
        ? (res.body as { value: GraphResourceServicePrincipal[] }).value[0]
        : undefined;
      if (!sp) continue;
      const roles = new Map<string, string>();
      for (const r of sp.appRoles) roles.set(r.id, r.value);
      const scopes = new Map<string, string>();
      for (const s of sp.oauth2PermissionScopes) scopes.set(s.id, s.value);
      lookup.set(resourceAppId, { displayName: sp.displayName, roles, scopes });
    }
  } catch {
    // Names are enrichment: fall back to GUIDs rather than failing the page.
  }
  return lookup;
}

/** The owners read of one application object, all pages. */
function ownersUrl(appObjectId: string): string {
  return `/applications/${appObjectId}/owners?$select=id,displayName,userPrincipalName&$top=999`;
}

/**
 * Owners of every application object, keyed by object id — one
 * `$expand=owners` sweep instead of one call per app. It is a separate,
 * parallel stream because the base read already expands
 * federatedIdentityCredentials and Graph rejects two expands in one request
 * (400, pinned in list-loading.int.test.ts). A list at the expand cap is
 * read in full; a failed re-read fails the load rather than claiming
 * "no owner".
 */
async function fetchAllOwners(graphFetch: GraphFetchFn): Promise<Map<string, AppOwner[]>> {
  const rows = await fetchAllPages<{ id: string; owners: GraphOwner[] }>(
    graphFetch,
    "/applications?$select=id&$expand=owners&$top=999",
    APP_READ_SCOPES
  );
  const full = await readFullCollections<GraphOwner>(
    graphFetch,
    new Map(rows.filter((r) => r.owners.length >= EXPAND_CAP).map((r) => [r.id, ownersUrl(r.id)])),
    APP_READ_SCOPES,
    "owner list of every app registration"
  );
  return new Map(rows.map((r) => [r.id, toAppOwners(full.get(r.id) ?? r.owners)]));
}

// ── Sign-in activity (resolved from SPs via appId) ─────────────────────

interface GraphSpIdMapping {
  id: string;
  appId: string;
  accountEnabled?: boolean;
}

/** Sign-in activity plus each app's service principal (object id and state), keyed by appId. */
type SignInActivityResult = AppActivitySnapshot & {
  spByAppId: Map<string, { id: string; accountEnabled?: boolean }>;
};

/**
 * The slow part of the page, loaded after the list: each app's service
 * principal state (Graph serves /servicePrincipals at most 100 per page) and
 * its sign-in activity (that sweep again, the throttled reports endpoint and
 * the provisioning logs). Keyed by appId.
 *
 * The service principal read runs alongside the activity sweep rather than
 * before it. A partial snapshot goes out only once that read has landed, so
 * each one carries the finished `spByAppId` — in practice at no cost, since
 * the sweep's first partial waits for the provisioning source and that
 * source needs the read's id → appId map. If the read fails, nothing is
 * published and the query fails after the sweep, where it used to fail
 * before the sweep started.
 */
async function fetchSignInActivity(
  graphFetch: GraphFetchFn,
  onProgress: (partial: SignInActivityResult) => void
): Promise<SignInActivityResult> {
  // SP objectId → appId for provisioning-log correlation, plus each
  // service principal's accountEnabled state
  const servicePrincipals = fetchAllPages<GraphSpIdMapping>(
    graphFetch,
    `/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id,appId,accountEnabled&$top=999`,
    APP_READ_SCOPES,
    { ConsistencyLevel: "eventual" }
  ).then((spMappings) => {
    const spIdToAppId = new Map<string, string>();
    const spByAppId = new Map<string, { id: string; accountEnabled?: boolean }>();
    for (const sp of spMappings) {
      spIdToAppId.set(sp.id, sp.appId);
      spByAppId.set(sp.appId, { id: sp.id, accountEnabled: sp.accountEnabled });
    }
    return { spIdToAppId, spByAppId };
  });

  let spByAppId: SignInActivityResult["spByAppId"] | undefined;
  const snapshot = await fetchAppSignInActivity(
    graphFetch,
    servicePrincipals.then((index) => {
      spByAppId = index.spByAppId;
      return index.spIdToAppId;
    }),
    "[App Registrations]",
    (partial) => {
      if (spByAppId) onProgress({ ...partial, spByAppId });
    }
  );

  // Rethrows a failed service principal read, deliberately only after the
  // sweep: failing at once would settle the query while the sweep keeps
  // reading in the background, and a Refresh would then start a second one.
  return { ...snapshot, spByAppId: (await servicePrincipals).spByAppId };
}

// ── Core fetch logic ────────────────────────────────────────────────────

/** The list read cached by useAppRegistrations (SP state + activity are separate). */
interface FetchResult {
  apps: AppRegistration[];
}

/**
 * Assemble one AppRegistration row from a raw Graph application object plus
 * its resolved lookups (permission names, owners). Shared by the full list
 * fetch and the targeted single-app refresh so both produce identical rows.
 * SP state and sign-in activity are merged in by the hook.
 */
function assembleAppRegistration(
  app: GraphApplicationObject,
  permLookup: Map<string, { displayName: string; roles: Map<string, string>; scopes: Map<string, string> }>,
  owners: AppOwner[]
): AppRegistration {
  const credentials = buildCredentials(
    app.keyCredentials,
    app.passwordCredentials,
    app.federatedIdentityCredentials ?? []
  );

  const permissions: AppPermission[] = [];
  for (const rra of app.requiredResourceAccess) {
    const resource = permLookup.get(rra.resourceAppId);
    const resourceName = resource?.displayName ?? rra.resourceAppId;

    for (const access of rra.resourceAccess) {
      let permName: string;
      if (access.type === "Role") {
        permName = resource?.roles.get(access.id) ?? access.id;
      } else {
        permName = resource?.scopes.get(access.id) ?? access.id;
      }
      const type = access.type === "Role" ? "Application" : "Delegated";
      permissions.push({
        name: permName,
        type,
        resourceDisplayName: resourceName,
        tier: tierForPermission(rra.resourceAppId, { id: access.id, name: permName }, type),
        appRoleId: type === "Application" ? access.id : undefined,
      });
    }
  }

  return {
    id: app.id,
    appId: app.appId,
    displayName: app.displayName,
    createdDateTime: app.createdDateTime,
    signInAudience: app.signInAudience,
    tags: app.tags ?? [],
    notes: app.notes,
    serviceManagementReference: app.serviceManagementReference ?? null,
    homepage: app.web?.homePageUrl ?? null,
    credentials,
    owners,
    permissions,
    registrationStatus: app.isDisabled ? "disabled" : "enabled",
    deletedDateTime: null,
  };
}

/**
 * Fetch and assemble a SINGLE app registration — the targeted-refresh
 * counterpart of fetchAppRegistrations, used after IDemFlow itself created
 * an app. Resolves only that app's owners and permission names (a handful
 * of calls) instead of re-reading every application, all owners, and the
 * tenant-wide sign-in activity sweep. SP state and activity come from the
 * hook's merge, which reads a new app as "no SP / no activity" — a
 * just-created app has none.
 */
async function fetchOneAppRegistration(
  graphFetch: GraphFetchFn,
  appObjectId: string
): Promise<AppRegistration> {
  const selectFields =
    "id,appId,displayName,createdDateTime,signInAudience,tags,notes,serviceManagementReference,isDisabled," +
    "web,keyCredentials,passwordCredentials,requiredResourceAccess";

  const resp = await graphFetch(
    `https://graph.microsoft.com/beta/applications/${appObjectId}?$select=${selectFields}&$expand=federatedIdentityCredentials`,
    { scopes: APP_READ_SCOPES }
  );
  const app: GraphApplicationObject = await resp.json();

  const resourceAppIds = new Set(
    app.requiredResourceAccess.map((rra) => rra.resourceAppId)
  );
  const [permLookup, owners] = await Promise.all([
    buildPermissionLookup(graphFetch, resourceAppIds),
    fetchAllPages<GraphOwner>(graphFetch, ownersUrl(app.id), APP_READ_SCOPES),
  ]);

  return assembleAppRegistration(app, permLookup, toAppOwners(owners));
}

async function fetchAppRegistrations(graphFetch: GraphFetchFn): Promise<FetchResult> {
  // 1. Fetch all application objects from the beta endpoint so we can read
  //    the `isDisabled` property — it's not exposed on v1.0 /applications.
  //    (expand federatedIdentityCredentials)
  const selectFields =
    "id,appId,displayName,createdDateTime,signInAudience,tags,notes,serviceManagementReference,isDisabled," +
    "web,keyCredentials,passwordCredentials,requiredResourceAccess";

  const applicationsRead = fetchAllPages<GraphApplicationObject>(
    graphFetch,
    `https://graph.microsoft.com/beta/applications?$select=${selectFields}&$expand=federatedIdentityCredentials&$top=999`,
    APP_READ_SCOPES
  );

  // In parallel with the list:
  //  - soft-deleted application objects from the recycle bin, surfaced as
  //    synthetic rows (registrationStatus="deleted") so admins can see and
  //    restore them. Non-fatal: on failure (e.g. missing permissions) we log
  //    and continue.
  //  - every app's owners (one $expand sweep, see fetchAllOwners)
  //  - permission names, as soon as the list names the resource apps
  const [applications, deletedApps, ownersByObjectId, permLookup] = await Promise.all([
    applicationsRead,
    fetchAllPages<GraphDeletedApplication>(
      graphFetch,
      "https://graph.microsoft.com/beta/directory/deletedItems/microsoft.graph.application?$select=id,appId,displayName,createdDateTime,signInAudience,tags,notes,serviceManagementReference,deletedDateTime&$top=999",
      APP_READ_SCOPES
    ).catch((err): GraphDeletedApplication[] => {
      console.warn("[App Registrations] Could not fetch deleted apps:", err);
      return [];
    }),
    fetchAllOwners(graphFetch),
    applicationsRead.then((apps) =>
      buildPermissionLookup(
        graphFetch,
        new Set(apps.flatMap((app) => app.requiredResourceAccess.map((rra) => rra.resourceAppId)))
      )
    ),
  ]);

  // An app missing from the owners sweep (created between the two reads)
  // has not been read, so it gets no invented owner list: it is read singly.
  const apps: AppRegistration[] = await Promise.all(
    applications.map(async (app) => {
      const owners =
        ownersByObjectId.get(app.id) ??
        toAppOwners(await fetchAllPages<GraphOwner>(graphFetch, ownersUrl(app.id), APP_READ_SCOPES));
      return assembleAppRegistration(app, permLookup, owners);
    })
  );

  // Surface deleted app registrations as synthetic entries so they appear
  // in the table alongside enabled/disabled apps. Deleted apps have no
  // owners, credentials, permissions or sign-in activity — those API calls
  // fail on a deleted object — so we leave those arrays empty, and SP state
  // and activity are an explicit null (never read), not "still loading".
  // Their grants are [] while deleted (grantedPermissionsOf).
  for (const del of deletedApps) {
    apps.push({
      id: del.id,
      appId: del.appId,
      displayName: del.displayName,
      createdDateTime: del.createdDateTime,
      signInAudience: del.signInAudience,
      tags: del.tags ?? [],
      notes: del.notes ?? null,
      serviceManagementReference: del.serviceManagementReference ?? null,
      homepage: null,
      credentials: [],
      owners: [],
      permissions: [],
      registrationStatus: "deleted",
      deletedDateTime: del.deletedDateTime ?? null,
      accountEnabled: null,
      lastActivity: null,
    });
  }

  return { apps };
}

// ── React Query hook ────────────────────────────────────────────────────

/**
 * Fetches all App Registrations (application objects) with their
 * configured permissions, owners, and credential status.
 *
 * Two queries. The list — owners from one `$expand` sweep, permission names
 * via `$batch` — renders first; service principal state and sign-in
 * activity (slow sweeps) follow and are merged in by appId. Both load ONCE
 * per tenant and session (staleTime: Infinity). The GRANTED application
 * permissions come from Enterprise Apps' full application read, shared
 * through its cache entry and joined by appId (spec ui-refocus, decision
 * 8c). IDemFlow's own changes are patched into the cache (updateAppOwners / updateAppStatus / addAppById);
 * external changes appear via the manual Refresh button, which reloads both.
 */
export function useAppRegistrations() {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();

  // Tenant-scoped key: each connected tenant keeps its own cached snapshot
  const queryKey = useMemo(
    () => ["appRegistrations", tenantKey] as const,
    [tenantKey]
  );

  const { data, isLoading, isRefetching, error, dataUpdatedAt } = useQuery({
    queryKey,
    queryFn: () => {
      // A list read afresh (Refresh) must not keep "disabled since" times or credential checks read before it.
      forgetDisabledSince(queryClient, tenantKey);
      forgetCredentialChecks(queryClient, tenantKey);
      return fetchAppRegistrations(graphFetch);
    },
    staleTime: Infinity,
    // Session cache: never garbage-collect the snapshot, so returning to
    // this page later doesn't silently re-run the expensive full fetch.
    gcTime: Infinity,
    // No placeholderData here: a same-key refetch keeps showing current
    // data natively, and on a tenant switch (key change) placeholderData
    // would show the OLD tenant's rows as if they were current.
  });

  // SP state + sign-in activity: its own query under the list's key (so
  // Refresh reloads both), started once the rows are on screen. It builds
  // its own SP mapping, so it does not depend on the list's ids. The two
  // activity sources degrade into diagnostics; only the SP sweep can throw,
  // and that failure is reported as a diagnostic below. It publishes partial
  // snapshots while the report sweep runs, so apps fill in page by page
  // instead of all at once after minutes.
  const activity = useQuery({
    queryKey: [...queryKey, "activity"],
    queryFn: (context) =>
      fetchSignInActivity(graphFetch, (partial) =>
        context.client.setQueryData<SignInActivityResult>(context.queryKey, partial)
      ),
    enabled: data !== undefined,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });

  // Grants: Enterprise Apps' cached full application read, no second sweep,
  // started like the activity query once the rows are on screen. All three
  // application types, so an own app whose service principal names another
  // or no owning tenant still finds its grants. Selected this way, every type
  // comes from that one read once it has rows (typeStates[0] = its state).
  const grantsRead = useEnterpriseApps(["myOrg", "microsoft", "thirdParty"], {
    activity: false,
    enabled: data !== undefined,
  });
  const grantsState = grantsRead.typeStates[0];
  // undefined = loading; null = failed without older rows, or never read
  // because the tenant id is unknown (decision 8c): Unknown, not stuck at "…".
  const grants = useMemo(
    () =>
      grantsState.hasData
        ? grantedByAppId(grantsRead.apps)
        : grantsState.error !== null || !grantsRead.tenantKnown
          ? null
          : undefined,
    [grantsState.hasData, grantsState.error, grantsRead.tenantKnown, grantsRead.apps]
  );

  // The merge fills only what the list read left undefined. Until the
  // activity query lands — for lastActivity: until the app's value is
  // final — those stay undefined: "still loading", never "no SP" / "Never".
  // Recycle-bin rows carry an explicit null (never read) and keep it.
  const apps = useMemo((): AppRegistration[] => {
    const loaded = activity.data;
    return (data?.apps ?? []).map((app) => ({
      ...app,
      accountEnabled:
        app.accountEnabled !== undefined
          ? app.accountEnabled
          : loaded && (loaded.spByAppId.get(app.appId)?.accountEnabled ?? null),
      servicePrincipalId: loaded?.spByAppId.get(app.appId)?.id,
      grantedPermissions: grantedPermissionsOf(app, grants, !!loaded?.spByAppId.has(app.appId)),
      lastActivity:
        app.lastActivity !== undefined
          ? app.lastActivity
          : activityOf(loaded, app.appId),
    }));
  }, [data, activity.data, grants]);

  // cancelRefetch: false — a Refresh while the activity sweep runs joins it.
  // With partial data in the cache, the default would start a second sweep
  // beside the first, which keeps reading: two full report sweeps drawing on
  // the tenant's shared throttling budget, and two writers in one cache entry.
  // The grants read (Enterprise Apps' full application read) reloads too: a
  // Refresh, or a change in the API permissions sheet, must show the grants as
  // they are now; while it still loads, the Refresh joins it.
  const reloadGrants = useCallback(() => {
    queryClient.invalidateQueries(
      { queryKey: ["enterpriseApps", tenantKey, "allApplications"] },
      { cancelRefetch: false }
    );
  }, [queryClient, tenantKey]);
  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
    reloadGrants();
  }, [queryClient, queryKey, reloadGrants]);

  /**
   * Targeted refresh after IDemFlow created an app registration: fetch just
   * that application and upsert it into the cached list instead of
   * re-querying the whole tenant. A service principal created with it is
   * patched into the activity entry, which the row reads it from, and the
   * Enterprise Apps reads are marked stale so they show it on their next mount.
   */
  const addAppById = useCallback(
    async (appObjectId: string, servicePrincipalId: string | null) => {
      const fresh = await fetchOneAppRegistration(graphFetch, appObjectId);
      if (servicePrincipalId) {
        const activityKey = [...queryKey, "activity"];
        queryClient.setQueryData<SignInActivityResult>(
          activityKey,
          (prev) => {
            if (!prev) return prev;
            const spByAppId = new Map(prev.spByAppId);
            // A new service principal is enabled.
            spByAppId.set(fresh.appId, { id: servicePrincipalId, accountEnabled: true });
            return { ...prev, spByAppId };
          },
          { updatedAt: queryClient.getQueryState(activityKey)?.dataUpdatedAt }
        );
        // refetchType "none": the grants read on this page is one of them, and
        // a full service principal sweep now would buy nothing it shows.
        queryClient.invalidateQueries({ queryKey: ["enterpriseApps", tenantKey], refetchType: "none" });
      }
      queryClient.setQueryData<FetchResult>(queryKey, (prev) => {
        if (!prev) return prev;
        const exists = prev.apps.some((a) => a.id === fresh.id);
        return {
          ...prev,
          apps: exists
            ? prev.apps.map((a) => (a.id === fresh.id ? fresh : a))
            : [...prev.apps, fresh],
        };
      });
    },
    [graphFetch, queryClient, queryKey, tenantKey]
  );

  /**
   * Patch the cached owners list for a single app registration in place.
   * Avoids a full refetch (which would re-query all apps, owners, permission
   * lookups and sign-in activity) when the caller already knows the resulting
   * owner list — e.g., after an optimistic add/remove from the owner popover.
   */
  const updateAppOwners = useCallback(
    (appObjectId: string, owners: AppOwner[]) => {
      queryClient.setQueryData<FetchResult>(
        queryKey,
        (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            apps: prev.apps.map((app) =>
              app.id === appObjectId ? { ...app, owners } : app
            ),
          };
        }
      );
    },
    [queryClient, queryKey]
  );

  /**
   * Patch the cached service management reference of one app registration
   * after the cell popover wrote it, so the row follows without a refetch.
   */
  const updateAppServiceManagementReference = useCallback(
    (appObjectId: string, serviceManagementReference: string | null) => {
      queryClient.setQueryData<FetchResult>(queryKey, (prev) =>
        prev && {
          ...prev,
          apps: prev.apps.map((app) =>
            app.id === appObjectId ? { ...app, serviceManagementReference } : app
          ),
        }
      );
    },
    [queryClient, queryKey]
  );

  /**
   * Optimistically flip the lifecycle status of a single app registration.
   *
   * Used by the App Registrations page's disable/enable/delete/restore
   * actions so the row badge reacts within one frame instead of waiting
   * for Graph's eventually-consistent beta endpoint (which can take up to
   * 10 seconds to report the new state). Returns the previous status so
   * the caller can roll back on failure.
   *
   * Sets `deletedDateTime` when transitioning to "deleted" and clears it
   * when restoring — keeps the cache consistent with what the next fresh
   * fetch would return.
   */
  const updateAppStatus = useCallback(
    (appObjectId: string, nextStatus: AppRegistrationStatus): AppRegistrationStatus | null => {
      let previous: AppRegistrationStatus | null = null;
      forgetDisabledSince(queryClient, tenantKey, appObjectId);
      queryClient.setQueryData<FetchResult>(
        queryKey,
        (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            apps: prev.apps.map((app) => {
              if (app.id !== appObjectId) return app;
              previous = app.registrationStatus;
              return {
                ...app,
                registrationStatus: nextStatus,
                deletedDateTime:
                  nextStatus === "deleted"
                    ? app.deletedDateTime ?? new Date().toISOString()
                    : nextStatus === "enabled"
                      ? null
                      : app.deletedDateTime,
              };
            }),
          };
        }
      );
      return previous;
    },
    [queryClient, queryKey, tenantKey]
  );

  return {
    apps,
    // A failed activity query becomes one error diagnostic: the panel names
    // it, and the Last Usage cells read "No data" instead of loading forever.
    diagnostics: activity.error
      ? [
          {
            source: "Service principals & sign-in activity",
            status: "error" as const,
            errorMessage: getErrorMessage(activity.error),
            hint: "Sign-in activity and service principal state could not be loaded. Refresh to try again.",
          },
        ]
      : activity.data?.diagnostics ?? [],
    isLoading,
    isRefetching,
    /**
     * True until SP state + sign-in activity have landed, and while they
     * reload — the list is already usable. Pending counts too: between the
     * list landing and the activity query starting, nothing is fetching yet.
     * Never true without a list: a failed list leaves the query disabled.
     */
    activityLoading: data !== undefined && (activity.isPending || activity.isFetching),
    error: error ? getErrorMessage(error) : null,
    dataUpdatedAt,
    refetch,
    addAppById,
    updateAppOwners,
    updateAppServiceManagementReference,
    updateAppStatus,
    /** Reload the grants after a delete or restore, so the Tier cell follows. */
    reloadGrants,
  };
}
