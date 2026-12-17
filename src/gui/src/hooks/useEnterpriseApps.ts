import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantId, useActiveTenantKey } from "@/contexts/TenantContext";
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
import {
  APP_TYPES,
  appTypeOf,
  readsFor,
  thirdPartyFilter,
  thirdPartyFromFastRead,
  type AppType,
} from "@/lib/apps/appType";
import { isGuid } from "@/lib/guid";
import { isHiddenFromUsers } from "@/lib/apps/enterpriseAppActions";
import { tierForPermission } from "@/lib/apps/apiPermissions";
import type {
  AppOwner,
  AppPermission,
} from "@/types/appRegistration";
import type {
  EnterpriseApp,
  EnterpriseAppFetchResult,
} from "@/types/enterpriseApp";

// ── Raw Graph API shapes ────────────────────────────────────────────────

interface GraphServicePrincipal {
  id: string;
  appId: string;
  displayName: string;
  servicePrincipalType: string;
  createdDateTime: string | null;
  accountEnabled: boolean;
  appRoleAssignmentRequired: boolean;
  appOwnerOrganizationId: string | null;
  publisherName: string | null;
  signInAudience: string | null;
  tags: string[];
  notes: string | null;
  homepage: string | null;
  /** Credentials added to the service principal itself, not its app registration. */
  keyCredentials: GraphCredential[];
  passwordCredentials: GraphCredential[];
  /** Present on the ordinary-application read, which expands owners. */
  owners?: GraphOwner[];
}

interface GraphAppRole {
  id: string;
  value: string;
  displayName: string;
}

interface GraphAppRoleAssignment {
  appRoleId: string;
  resourceId: string;
  resourceDisplayName: string;
}

interface GraphOAuth2PermissionGrant {
  clientId: string;
  consentType: string;
  resourceId: string;
  scope: string;
}

/** A certificate or secret, as far as its expiry goes. */
interface GraphCredential {
  endDateTime: string;
}

interface GraphApplication {
  id: string;
  appId: string;
  keyCredentials: GraphCredential[];
  passwordCredentials: GraphCredential[];
  tags?: string[];
}

interface GraphOwner {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
}

// ── Helper functions ────────────────────────────────────────────────────

/**
 * resourceId → (appRoleId → permission value), for turning the GUIDs in an
 * appRoleAssignment into permission names. Exported because the Access
 * Analyzer needs the same resolution, both for the apps a user owns and for a
 * service principal's own application permissions.
 *
 * Best-effort by design: a resource that cannot be read keeps its GUIDs (the
 * permission row stays, only unnamed), and so does every resource when the
 * whole lookup fails — a dropped row would read as "never granted".
 */
export async function buildAppRoleLookup(
  graphFetch: GraphFetchFn,
  resourceIds: Set<string>
): Promise<Map<string, Map<string, string>>> {
  const lookup = new Map<string, Map<string, string>>();
  try {
    const results = await graphBatch(
      graphFetch,
      [...resourceIds].map((id) => ({ id, url: `/servicePrincipals/${id}?$select=id,appRoles` })),
      APP_READ_SCOPES
    );
    for (const [id, res] of results) {
      if (res.status !== 200) continue;
      const { appRoles } = res.body as { appRoles: GraphAppRole[] };
      lookup.set(id, new Map(appRoles.map((role) => [role.id, role.value])));
    }
  } catch {
    // Names are enrichment: fall back to GUIDs rather than failing the caller.
  }
  return lookup;
}

/**
 * resourceId → display name and client id, best-effort like buildAppRoleLookup.
 * The client id is what the tier lookup needs: the tier data covers Microsoft
 * Graph's permissions only. Exported for the Access Analyzer's API permissions and
 * owned apps.
 */
export async function fetchResourceInfo(
  graphFetch: GraphFetchFn,
  resourceIds: Set<string>
): Promise<Map<string, { displayName: string; appId: string }>> {
  const info = new Map<string, { displayName: string; appId: string }>();
  try {
    const results = await graphBatch(
      graphFetch,
      [...resourceIds].map((id) => ({ id, url: `/servicePrincipals/${id}?$select=id,displayName,appId` })),
      APP_READ_SCOPES
    );
    for (const [id, res] of results) {
      if (res.status === 200) info.set(id, res.body as { displayName: string; appId: string });
    }
  } catch {
    // Unnamed resources render as "Unknown", and their permissions' tiers stay unknown.
  }
  return info;
}

/**
 * Map every owner to the row shape, service principals included: an app owned
 * only by another app has an owner (spec ui-refocus, decision 12a). A service
 * principal has no UPN, so it carries an empty one — and no mailbox: every
 * mail path keeps only owners with a UPN (or mail). Shared by App
 * Registrations' owner read.
 */
export function toAppOwners(owners: GraphOwner[]): AppOwner[] {
  return owners.map((o) => ({
    id: o.id,
    // Never the object id as a name (UX rule 1); the id stays on the row.
    displayName: o.displayName || "Unnamed owner",
    userPrincipalName: o.userPrincipalName ?? "",
  }));
}

/**
 * Application permissions GRANTED to every service principal of one type
 * (ordinary applications or managed identities), keyed by SP object id.
 *
 * Read as an `$expand=appRoleAssignments` sweep instead of one call per
 * SP — the collection has no tenant-wide form and cannot be filtered by
 * principalId, but it can ride along on the list. An SP whose expansion hit
 * EXPAND_CAP is re-read in full (following nextLink), and a failed re-read
 * FAILS THE LOAD: a truncated list would under-report a T0 grant, which is
 * the one failure mode this column must never have. The expansion's default
 * projection carries appRoleId / resourceId / resourceDisplayName.
 */
async function fetchAppRoleAssignments(
  graphFetch: GraphFetchFn,
  type: "Application" | "ManagedIdentity"
): Promise<Map<string, GraphAppRoleAssignment[]>> {
  const rows = await fetchAllPages<{ id: string; appRoleAssignments: GraphAppRoleAssignment[] }>(
    graphFetch,
    `/servicePrincipals?$filter=servicePrincipalType eq '${type}'&$select=id&$expand=appRoleAssignments&$top=999`,
    APP_READ_SCOPES
  );

  const assignments = new Map(rows.map((r) => [r.id, r.appRoleAssignments]));
  // An expanded assignment of an agent identity comes back with resourceId
  // null (verified live 2026-11-10) while the per-object read carries it: one
  // null id in the name lookup's $batch fails the whole batch, so every
  // permission of every app showed as a GUID. Re-read those like a capped one.
  const truncated = new Map(
    rows
      .filter((r) => r.appRoleAssignments.length >= EXPAND_CAP || r.appRoleAssignments.some((a) => !a.resourceId))
      .map((r) => [
        r.id,
        `/servicePrincipals/${r.id}/appRoleAssignments?$select=appRoleId,resourceId,resourceDisplayName&$top=999`,
      ])
  );
  const full = await readFullCollections<GraphAppRoleAssignment>(
    graphFetch,
    truncated,
    APP_READ_SCOPES,
    "application permissions of every enterprise application"
  );
  for (const [id, list] of full) assignments.set(id, list);
  return assignments;
}

/**
 * Complete the owner lists the application read expanded. At the 20-item cap
 * the expansion may hide owners, so a list that hit it is re-read in full.
 */
async function completeOwners(
  graphFetch: GraphFetchFn,
  applications: GraphServicePrincipal[]
): Promise<void> {
  const truncated = new Map(
    applications
      .filter((sp) => sp.owners!.length >= EXPAND_CAP)
      .map((sp) => [sp.id, `/servicePrincipals/${sp.id}/owners?$select=id,displayName,userPrincipalName&$top=999`])
  );
  const full = await readFullCollections<GraphOwner>(
    graphFetch,
    truncated,
    APP_READ_SCOPES,
    "owner list of every enterprise application"
  );
  for (const sp of applications) {
    const owners = full.get(sp.id);
    if (owners) sp.owners = owners;
  }
}

interface CredentialAndObjectInfo {
  credMap: Map<string, { credentials: GraphCredential[]; hasHideTag: boolean }>;
}

/**
 * The earliest expiry among some credentials (expired ones included) and
 * whether any has expired: what the Credentials column shows.
 */
function credentialExpiry(credentials: GraphCredential[]): { earliestExpiry: string | null; hasExpired: boolean } {
  const now = new Date();
  const expiries = credentials
    .filter((c) => c.endDateTime)
    .map((c) => new Date(c.endDateTime))
    .sort((a, b) => a.getTime() - b.getTime());
  return {
    earliestExpiry: expiries[0]?.toISOString() ?? null,
    hasExpired: expiries.some((d) => d < now),
  };
}

/**
 * The credentials and the `HideApp` tag of every app registration in this
 * tenant, keyed by appId. The tag tells whether "Show to users" can work on
 * the service principal at all (spec enterprise-app-actions, decision 6).
 */
async function fetchCredentialInfo(graphFetch: GraphFetchFn): Promise<CredentialAndObjectInfo> {
  const credMap = new Map<string, { credentials: GraphCredential[]; hasHideTag: boolean }>();

  const apps = await fetchAllPages<GraphApplication>(
    graphFetch,
    "/applications?$select=id,appId,keyCredentials,passwordCredentials,tags&$top=999",
    APP_READ_SCOPES
  );

  for (const app of apps) {
    credMap.set(app.appId, {
      credentials: [...(app.keyCredentials ?? []), ...(app.passwordCredentials ?? [])],
      hasHideTag: isHiddenFromUsers(app.tags ?? []),
    });
  }

  return { credMap };
}


// ── Core fetch logic ────────────────────────────────────────────────────

/**
 * The three list reads the page is assembled from (ADR 0006). Every
 * application type is in `allApplications`; `thirdParty` is the fast read
 * of one of them, used while nothing else of the full read is needed.
 */
export type EnterpriseAppSource = "allApplications" | "thirdParty" | "managedIdentities";

const SELECT_FIELDS =
  "id,appId,displayName,servicePrincipalType,createdDateTime,accountEnabled,appRoleAssignmentRequired," +
  "appOwnerOrganizationId,publisherName,signInAudience,tags,notes,homepage,keyCredentials,passwordCredentials";

/**
 * One source's service principals, each with its owners and granted
 * application permissions.
 *
 * - allApplications: `servicePrincipalType eq` is a default filter, so the
 *   read is BASIC and owners ride along via `$expand`; application
 *   permissions come from a parallel id-only `$expand` sweep (one expansion
 *   per request). Lists at the 20-item cap are completed.
 * - managedIdentities: the same, without owners — Azure owns their
 *   lifecycle and they cannot hold owners, so an explicit empty list.
 * - thirdParty: any filter on `appOwnerOrganizationId` is an ADVANCED query,
 *   which rejects `$expand`, so owners and permissions are read per app in
 *   batches, every page followed. A 404 there means the advanced index still
 *   listed an app deleted moments ago: the app is dropped, not failed.
 *
 * The owners read must match what the owner popover writes
 * (`/servicePrincipals/{id}/owners`, see components/enterprise/columns.tsx).
 */
async function fetchSourcePrincipals(
  graphFetch: GraphFetchFn,
  source: EnterpriseAppSource,
  tenantId: string
): Promise<{ sps: GraphServicePrincipal[]; assignmentsBySp: Map<string, GraphAppRoleAssignment[]> }> {
  if (source === "managedIdentities") {
    const [sps, assignmentsBySp] = await Promise.all([
      fetchAllPages<GraphServicePrincipal>(
        graphFetch,
        `/servicePrincipals?$filter=servicePrincipalType eq 'ManagedIdentity'&$select=${SELECT_FIELDS}&$top=999`,
        APP_READ_SCOPES
      ),
      fetchAppRoleAssignments(graphFetch, "ManagedIdentity"),
    ]);
    for (const sp of sps) sp.owners = [];
    return { sps, assignmentsBySp };
  }

  if (source === "allApplications") {
    const [sps, assignmentsBySp] = await Promise.all([
      fetchAllPages<GraphServicePrincipal>(
        graphFetch,
        `/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=${SELECT_FIELDS}&$expand=owners&$top=999`,
        APP_READ_SCOPES
      ),
      fetchAppRoleAssignments(graphFetch, "Application"),
    ]);
    await completeOwners(graphFetch, sps);
    return { sps, assignmentsBySp };
  }

  // Third-party: not our tenant, not Microsoft's.
  // shortcut: whether Graph's negation includes apps with a NULL owning tenant
  // is unverified (the DEV tenant has none); list-loading.int.test.ts checks it
  // in any tenant that has one — the full read classifies them third-party.
  const listed = await fetchAllPages<GraphServicePrincipal>(
    graphFetch,
    `/servicePrincipals?$filter=${thirdPartyFilter(tenantId)}&$count=true&$select=${SELECT_FIELDS}&$top=999`,
    APP_READ_SCOPES,
    { ConsistencyLevel: "eventual" }
  );
  const [owners, assignments] = await Promise.all([
    readFullCollections<GraphOwner>(
      graphFetch,
      new Map(listed.map((sp) => [sp.id, `/servicePrincipals/${sp.id}/owners?$select=id,displayName,userPrincipalName&$top=999`])),
      APP_READ_SCOPES,
      "owner list of every third-party application",
      true
    ),
    readFullCollections<GraphAppRoleAssignment>(
      graphFetch,
      new Map(listed.map((sp) => [
        sp.id,
        `/servicePrincipals/${sp.id}/appRoleAssignments?$select=appRoleId,resourceId,resourceDisplayName&$top=999`,
      ])),
      APP_READ_SCOPES,
      "application permissions of every third-party application",
      true
    ),
  ]);
  const sps = listed.filter((sp) => owners.has(sp.id) && assignments.has(sp.id));
  for (const sp of sps) sp.owners = owners.get(sp.id);
  return { sps, assignmentsBySp: assignments };
}

/**
 * One source of the Enterprise Apps list: its service principals with owners,
 * credential state and permissions — everything but sign-in activity, which
 * is a set of slow tenant-wide sweeps and loads separately.
 *
 * The admin-consented delegated grants and the credential read are
 * tenant-wide and run beside the source's own reads (the credential read only
 * for the full read, the one source with this tenant's app registrations), so
 * a Refresh or a permission change reloads them with the rows. Only the permission-name
 * lookups wait, because they need the resource ids the assignments name.
 * Exported for its unit test.
 */
export async function fetchEnterpriseApps(
  graphFetch: GraphFetchFn,
  source: EnterpriseAppSource,
  tenantId: string
): Promise<EnterpriseAppFetchResult> {
  const [{ sps: servicePrincipals, assignmentsBySp }, oauth2Grants, { credMap }] = await Promise.all([
    fetchSourcePrincipals(graphFetch, source, tenantId),
    // Delegated grants, admin-consented (AllPrincipals) — one tenant-wide read
    fetchAllPages<GraphOAuth2PermissionGrant>(
      graphFetch,
      `/oauth2PermissionGrants?$filter=consentType eq 'AllPrincipals'&$top=999`,
      APP_READ_SCOPES
    ),
    // App registration credentials, keyed by appId of THIS tenant's app
    // registrations: only the full read holds such rows. A managed identity has no
    // application object, a third-party app's lives in its publisher's tenant.
    source === "allApplications" ? fetchCredentialInfo(graphFetch) : { credMap: new Map() },
  ]);

  const resourceIdsForRoles = new Set<string>();
  for (const assignments of assignmentsBySp.values()) {
    for (const a of assignments) resourceIdsForRoles.add(a.resourceId);
  }

  // Only this source's own clients: naming the resources of other apps'
  // grants would cost batch requests for rows this read does not show.
  const ownIds = new Set(servicePrincipals.map((sp) => sp.id));
  const grantsByClient = new Map<string, GraphOAuth2PermissionGrant[]>();
  const resourceIdsForGrants = new Set<string>();
  for (const grant of oauth2Grants) {
    if (!ownIds.has(grant.clientId)) continue;
    const list = grantsByClient.get(grant.clientId) ?? [];
    list.push(grant);
    grantsByClient.set(grant.clientId, list);
    resourceIdsForGrants.add(grant.resourceId);
  }

  // Permission names, resource display names and client ids
  const [appRoleLookup, resources] = await Promise.all([
    buildAppRoleLookup(graphFetch, resourceIdsForRoles),
    fetchResourceInfo(graphFetch, new Set([...resourceIdsForRoles, ...resourceIdsForGrants])),
  ]);

  const apps: EnterpriseApp[] = servicePrincipals.map((sp) => {
    const permissions: AppPermission[] = [];

    for (const a of assignmentsBySp.get(sp.id) ?? []) {
      const roleMap = appRoleLookup.get(a.resourceId);
      const permName = roleMap?.get(a.appRoleId) ?? a.appRoleId;
      if (permName === "00000000-0000-0000-0000-000000000000") continue;
      const resource = resources.get(a.resourceId);
      permissions.push({
        name: permName,
        type: "Application",
        resourceDisplayName: a.resourceDisplayName || resource?.displayName || "Unknown",
        tier: tierForPermission(resource?.appId ?? null, { id: a.appRoleId, name: permName }, "Application"),
        appRoleId: a.appRoleId,
      });
    }

    for (const grant of grantsByClient.get(sp.id) ?? []) {
      const scopes = grant.scope.trim().split(/\s+/).filter(Boolean);
      const resName = resources.get(grant.resourceId)?.displayName || "Unknown";
      for (const scope of scopes) {
        permissions.push({ name: scope, type: "Delegated", resourceDisplayName: resName, tier: null });
      }
    }

    const credInfo = credMap.get(sp.appId);
    // A secret or certificate on the service principal authenticates just the
    // same (third-party apps carry theirs there). A managed identity's are
    // Azure's own, rotated internally, so they are no governance signal.
    const { earliestExpiry, hasExpired } = credentialExpiry([
      ...(credInfo?.credentials ?? []),
      ...(sp.servicePrincipalType === "ManagedIdentity"
        ? []
        : [...(sp.keyCredentials ?? []), ...(sp.passwordCredentials ?? [])]),
    ]);

    return {
      id: sp.id,
      appId: sp.appId,
      displayName: sp.displayName,
      servicePrincipalType: sp.servicePrincipalType,
      appType: appTypeOf(sp, tenantId),
      createdDateTime: sp.createdDateTime,
      accountEnabled: sp.accountEnabled,
      assignmentRequired: sp.appRoleAssignmentRequired,
      appOwnerOrganizationId: sp.appOwnerOrganizationId,
      publisherName: sp.publisherName,
      signInAudience: sp.signInAudience,
      tags: sp.tags,
      applicationHasHideTag: credInfo?.hasHideTag,
      notes: sp.notes,
      homepage: sp.homepage,
      earliestCredentialExpiry: earliestExpiry,
      hasExpiredCredentials: hasExpired,
      // Every source sets owners (managed identities: an explicit []); the
      // full read always carries the expanded array (pinned in
      // list-loading.int.test.ts) — no silent default, it would read as
      // "no owner".
      owners: toAppOwners(sp.owners!),
      permissions,
      // lastActivity is merged in by the hook once the activity query lands.
    };
  });

  return { apps };
}

/**
 * Service principal object id → appId of every application, for matching
 * provisioning-log entries (which name the service principal) to rows. Read
 * by the activity query itself, so the sweep never waits for, or restarts
 * with, the selected list (same pattern as useAppRegistrations). Managed
 * identities are not provisioning targets.
 */
async function fetchSpIdToAppId(graphFetch: GraphFetchFn): Promise<Map<string, string>> {
  const rows = await fetchAllPages<{ id: string; appId: string }>(
    graphFetch,
    `/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id,appId&$top=999`,
    APP_READ_SCOPES
  );
  return new Map(rows.map((r) => [r.id, r.appId]));
}

// ── React Query hook ────────────────────────────────────────────────────

const ALL_TYPES: readonly AppType[] = APP_TYPES.map((t) => t.value);

/** Load state of one selected type, from the read its rows come from. */
export interface AppTypeState {
  type: AppType;
  hasData: boolean;
  /** Loading for the first time or reloading. */
  isFetching: boolean;
  /** Set when the last load failed — the type may still have older rows. */
  error: string | null;
  /** When the rows shown were read; 0 without rows. */
  dataUpdatedAt: number;
  retry: () => void;
}

/**
 * The Enterprise Applications (service principals) of the selected types;
 * an empty selection means all four (lib/apps/appType.ts, ADR 0006).
 *
 * Each list read is its own query, cached for the session per tenant
 * (staleTime: Infinity), so switching types back and forth reads nothing
 * twice. While the full application read is cached, third-party rows come
 * from it rather than from the fast third-party read — and it stays
 * subscribed, so a Refresh reloads it.
 *
 * Sign-in activity (SP sweep at Graph's 100-per-page cap, the throttled
 * reports endpoint, provisioning logs) is one query per tenant, independent
 * of the selection (`activity: false` skips it): it starts as soon as the tenant is known, fills in app
 * by app while the report pages land, and is merged in by appId; until an
 * app's value is final, its `lastActivity` is undefined, never "Never".
 * Every query sits under one key prefix, so Refresh's invalidation reloads
 * the active ones together. `enabled: false` holds every read until the
 * caller is ready; cached rows still show.
 */
export function useEnterpriseApps(
  selection: readonly AppType[],
  { activity: withActivity = true, enabled = true } = {}
) {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();
  const tenantId = useActiveTenantId();
  // Nothing is read or cached against an empty or placeholder tenant id: the
  // third-party filter and the classification both depend on it.
  const tenantKnown = isGuid(tenantId);

  // Tenant-scoped key prefix: each connected tenant keeps its own snapshots
  const baseKey = useMemo(() => ["enterpriseApps", tenantKey] as const, [tenantKey]);
  const visibleTypes = selection.length > 0 ? selection : ALL_TYPES;
  const keyOf = useCallback((source: EnterpriseAppSource) => [...baseKey, source], [baseKey]);
  // A cached full read also serves the third-party rows (ADR 0006).
  const reads = readsFor(selection, queryClient.getQueryData(keyOf("allApplications")) !== undefined);

  // No placeholderData: a same-key refetch keeps showing current data
  // natively, and on a tenant switch placeholderData would show the OLD
  // tenant's rows as if they were current.
  const listQuery = (source: EnterpriseAppSource, readEnabled: boolean) => ({
    queryKey: keyOf(source),
    queryFn: () => {
      // A list read afresh (Refresh) must not keep "disabled since" times or credential checks read before it.
      forgetDisabledSince(queryClient, tenantKey);
      forgetCredentialChecks(queryClient, tenantKey);
      return fetchEnterpriseApps(graphFetch, source, tenantId);
    },
    enabled: tenantKnown && readEnabled && enabled,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const allApplications = useQuery(listQuery("allApplications", reads.allApplications));
  const thirdParty = useQuery(listQuery("thirdParty", reads.thirdParty));
  const managedIdentities = useQuery(listQuery("managedIdentities", reads.managedIdentities));

  const activity = useQuery({
    queryKey: [...baseKey, "activity"],
    // Publishes partial snapshots while the report sweep runs, so apps fill
    // in page by page instead of all at once after minutes.
    queryFn: (context) =>
      fetchAppSignInActivity(
        graphFetch,
        fetchSpIdToAppId(graphFetch),
        "[Enterprise Apps]",
        (partial) => context.client.setQueryData<AppActivitySnapshot>(context.queryKey, partial)
      ),
    // Off for callers that never read it (the start page): the report
    // endpoint's throttling budget is the tightest in Graph.
    enabled: tenantKnown && withActivity && enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    // Every source already degrades into a diagnostic instead of throwing.
    retry: false,
  });

  // Third-party rows stay on the fast read until a full read has rows.
  const fastThirdParty = thirdPartyFromFastRead(
    reads,
    allApplications.data !== undefined,
    thirdParty.data !== undefined
  );

  /** The query a type's rows come from. */
  const sourceOf = (type: AppType) =>
    type === "managedIdentity"
      ? managedIdentities
      : type === "thirdParty" && fastThirdParty
        ? thirdParty
        : allApplications;

  const typeStates: AppTypeState[] = visibleTypes.map((type) => {
    const q = sourceOf(type);
    return {
      type,
      hasData: q.data !== undefined,
      // A disabled query waiting for the tenant id counts as loading too.
      isFetching: q.isFetching || (q.isPending && !q.error),
      error: q.error ? getErrorMessage(q.error) : null,
      dataUpdatedAt: q.dataUpdatedAt,
      retry: () => void q.refetch(),
    };
  });

  // Rows of the visible types from the reads that hold them. Third-party rows
  // come from exactly one of the two application reads, so no row repeats;
  // while the fast read is the source, the full read adds nothing yet.
  const visibleKey = visibleTypes.join();
  const apps = useMemo((): EnterpriseApp[] => {
    const wanted = new Set(visibleKey.split(","));
    const rows = [
      ...((fastThirdParty ? thirdParty.data : allApplications.data)?.apps ?? []),
      ...(managedIdentities.data?.apps ?? []),
    ];
    return rows
      .filter((app) => wanted.has(app.appType))
      .map((app) => ({ ...app, lastActivity: activityOf(activity.data, app.appId) }));
  }, [
    visibleKey,
    fastThirdParty,
    allApplications.data,
    thirdParty.data,
    managedIdentities.data,
    activity.data,
  ]);

  const withData = typeStates.filter((s) => s.hasData);

  // cancelRefetch: false — a Refresh while the activity sweep runs joins it.
  // With partial data in the cache, the default would start a second sweep
  // beside the first, which keeps reading: two full report sweeps drawing on
  // the tenant's shared throttling budget, and two writers in one cache entry.
  // Only the subscribed (selected) reads reload; the rest are marked stale.
  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: baseKey }, { cancelRefetch: false });
  }, [queryClient, baseKey]);

  /**
   * Patch one service principal in place in every list read that holds it,
   * or remove it with `null` (a deleted app). Used after an owner edit and
   * by the row actions' optimistic updates, so neither needs a full refetch.
   */
  const updateApp = useCallback(
    (spObjectId: string, patch: Partial<EnterpriseApp> | null) => {
      // A status change or a delete makes the cached "disabled since" stale.
      if (patch === null || patch.accountEnabled !== undefined) {
        forgetDisabledSince(queryClient, tenantKey, spObjectId);
      }
      // Only caches that hold the row, keeping their load time. setQueryData
      // always records a success, which would hide a failed reload: such a
      // cache keeps its old rows, as its banner says. A stale mark is set again.
      for (const source of ["allApplications", "thirdParty", "managedIdentities"] as const) {
        const key = keyOf(source);
        const prev = queryClient.getQueryData<EnterpriseAppFetchResult>(key);
        const state = queryClient.getQueryState(key);
        if (!prev?.apps.some((app) => app.id === spObjectId) || state?.error) continue;
        queryClient.setQueryData<EnterpriseAppFetchResult>(
          key,
          {
            ...prev,
            apps:
              patch === null
                ? prev.apps.filter((app) => app.id !== spObjectId)
                : prev.apps.map((app) => (app.id === spObjectId ? { ...app, ...patch } : app)),
          },
          { updatedAt: state?.dataUpdatedAt }
        );
        if (state?.isInvalidated) queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
      }
    },
    [queryClient, keyOf, tenantKey]
  );

  /** Patch the cached owners of one service principal (owner popover). */
  const updateAppOwners = useCallback(
    (spObjectId: string, owners: AppOwner[]) => updateApp(spObjectId, { owners }),
    [updateApp]
  );

  return {
    apps,
    typeStates,
    /** False while the tenant id is unknown or no GUID: nothing is read then. */
    tenantKnown,
    // Should the activity query fail anyway, say so as a diagnostic: the
    // Last Usage cells then read "No data" instead of loading forever.
    diagnostics: activity.error
      ? [
          {
            source: "Sign-in activity",
            status: "error" as const,
            errorMessage: getErrorMessage(activity.error),
            hint: "Sign-in activity could not be loaded. Refresh to try again.",
          },
        ]
      : activity.data?.diagnostics ?? [],
    /** No selected type has rows yet and one is still loading — show the skeleton. */
    isLoading: withData.length === 0 && typeStates.some((s) => !s.error),
    /** Any selected type is loading or reloading; false once every one has rows or an error. */
    isFetching: typeStates.some((s) => s.isFetching),
    /** Any selected type's last load failed. */
    failed: typeStates.some((s) => s.error !== null),
    /** True until sign-in activity has landed, and while it reloads; never while it is not read. */
    activityLoading: tenantKnown && withActivity && (activity.isPending || activity.isFetching),
    /** The oldest load time among the selected types with rows. */
    dataUpdatedAt: withData.length > 0 ? Math.min(...withData.map((s) => s.dataUpdatedAt)) : 0,
    refetch,
    updateApp,
    updateAppOwners,
  };
}
