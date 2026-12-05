/**
 * Reads the merged API-permission state for ONE app registration or service
 * principal.
 *
 * Deliberately per-object rather than an extension of the two list hooks. Those
 * fetch the whole tenant once with `staleTime: Infinity` because their job is
 * an inventory; this one backs a surface the admin CHANGES, so it re-reads on
 * open (`staleTime: 0`) and after every write. A permission sheet showing an
 * hours-old snapshot would let an admin remove a permission that is no longer
 * there, or miss one somebody else added.
 *
 * It is also the only place in IDemFlow that reads BOTH halves of the picture:
 * what the app registration DECLARES and what has actually been CONSENTED to.
 */

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { fetchAllPages } from "@/lib/graphHelpers";
import { fetchResourceApiCatalogs } from "@/lib/apps/resourceApiCatalog";
import { mergeApiPermissions } from "@/lib/apps/apiPermissions";
import { APP_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type {
  GraphAppRoleAssignment,
  GraphOauth2PermissionGrant,
  GraphRequiredResourceAccess,
  ManagedApiPermission,
} from "@/types/apiPermission";

/** Which object's permissions are being managed. */
export type ApiPermissionTarget =
  | {
      kind: "application";
      /** Application OBJECT id — what /applications/{id} takes. */
      objectId: string;
      appId: string;
      displayName: string;
    }
  | {
      kind: "servicePrincipal";
      /** Service principal OBJECT id. */
      objectId: string;
      appId: string;
      displayName: string;
      /** "ManagedIdentity", "Application", "ServiceIdentity"… drives the advisory copy. */
      servicePrincipalType?: string | null;
    };

export interface ApiPermissionState {
  permissions: ManagedApiPermission[];
  /**
   * Object id of the CLIENT service principal — the enterprise application
   * that actually holds the grants. Null for an app registration that has none
   * yet, in which case nothing can be consented until one is created.
   */
  servicePrincipalId: string | null;
  /**
   * For a service principal target: the name of its app registration, when one
   * exists in this tenant. Drives the advisory that permissions are better
   * managed there.
   * Null is not an error: a multi-tenant app's application object lives in the
   * publisher's tenant, and a managed identity never has one.
   */
  appRegistrationName: string | null;
}

/** Read an application's declared permissions. */
async function fetchDeclared(
  graphFetch: GraphFetch,
  objectId: string,
): Promise<GraphRequiredResourceAccess[]> {
  const response = await graphFetch(
    `/applications/${objectId}?$select=id,appId,requiredResourceAccess`,
    { scopes: APP_READ_SCOPES },
  );
  const app: { requiredResourceAccess?: GraphRequiredResourceAccess[] } = await response.json();
  return app.requiredResourceAccess ?? [];
}

/** Resolve the service principal that carries an app registration's grants. */
async function fetchClientServicePrincipalId(
  graphFetch: GraphFetch,
  appId: string,
): Promise<string | null> {
  const response = await graphFetch(
    `/servicePrincipals?$filter=appId eq '${appId}'&$select=id&$top=1`,
    { scopes: APP_READ_SCOPES },
  );
  const data: { value: { id: string }[] } = await response.json();
  return data.value[0]?.id ?? null;
}

/**
 * Read the grants held by one service principal.
 *
 * `id` is on the $select for a reason the list pages never needed it for: it
 * is the DELETE handle. Without it a permission can be shown but not revoked.
 *
 * Delegated grants are read WITHOUT a consentType filter, unlike the Enterprise
 * Apps list. Per-user consents matter here: revoking tenant-wide consent while
 * users hold their own leaves the access in place, and an admin who cannot see
 * that will believe the revoke was complete.
 */
async function fetchGrants(
  graphFetch: GraphFetch,
  servicePrincipalId: string,
): Promise<{
  appRoleAssignments: GraphAppRoleAssignment[];
  delegatedGrants: GraphOauth2PermissionGrant[];
}> {
  const [appRoleAssignments, delegatedGrants] = await Promise.all([
    fetchAllPages<GraphAppRoleAssignment>(
      graphFetch,
      `/servicePrincipals/${servicePrincipalId}/appRoleAssignments?$select=id,appRoleId,resourceId,resourceDisplayName&$top=999`,
      APP_READ_SCOPES,
    ),
    fetchAllPages<GraphOauth2PermissionGrant>(
      graphFetch,
      `/oauth2PermissionGrants?$filter=clientId eq '${servicePrincipalId}'&$top=999`,
      APP_READ_SCOPES,
    ),
  ]);
  return { appRoleAssignments, delegatedGrants };
}

/** Name the app registration behind a service principal, if it lives in this tenant. */
async function fetchAppRegistrationName(
  graphFetch: GraphFetch,
  appId: string,
): Promise<string | null> {
  try {
    const response = await graphFetch(
      `/applications?$filter=appId eq '${appId}'&$select=id,displayName&$top=1`,
      { scopes: APP_READ_SCOPES },
    );
    const data: { value: { displayName: string }[] } = await response.json();
    return data.value[0]?.displayName ?? null;
  } catch {
    // Advisory only — never fail the sheet over a label.
    return null;
  }
}

/** The whole read, in one place. */
async function fetchApiPermissionState(
  graphFetch: GraphFetch,
  target: ApiPermissionTarget,
): Promise<ApiPermissionState> {
  const isApplication = target.kind === "application";

  const [declared, servicePrincipalId, appRegistrationName] = await Promise.all([
    isApplication ? fetchDeclared(graphFetch, target.objectId) : Promise.resolve(null),
    isApplication
      ? fetchClientServicePrincipalId(graphFetch, target.appId)
      : Promise.resolve(target.objectId),
    isApplication
      ? Promise.resolve(null)
      : fetchAppRegistrationName(graphFetch, target.appId),
  ]);

  const grants = servicePrincipalId
    ? await fetchGrants(graphFetch, servicePrincipalId)
    : { appRoleAssignments: [], delegatedGrants: [] };

  // Declarations name a resource by client id, grants by object id — both sets
  // are resolved so the merge can cross between them.
  const resourceAppIds = new Set((declared ?? []).map((entry) => entry.resourceAppId));
  const resourceObjectIds = new Set<string>([
    ...grants.appRoleAssignments.map((a) => a.resourceId),
    ...grants.delegatedGrants.map((g) => g.resourceId),
  ]);
  const catalogs = await fetchResourceApiCatalogs(graphFetch, resourceAppIds, resourceObjectIds);

  return {
    permissions: mergeApiPermissions({
      declared,
      appRoleAssignments: grants.appRoleAssignments,
      delegatedGrants: grants.delegatedGrants,
      catalogs,
    }),
    servicePrincipalId,
    appRegistrationName,
  };
}

/**
 * Merged permission state for one object.
 *
 * Pass `target: null` to keep the query idle — the sheet mounts before an
 * object is chosen and must not fire a read for nothing.
 */
export function useAppApiPermissions(target: ApiPermissionTarget | null) {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();

  const queryKey = useMemo(
    () => ["apiPermissions", tenantKey, target?.kind ?? "none", target?.objectId ?? "none"] as const,
    [tenantKey, target?.kind, target?.objectId],
  );

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey,
    queryFn: () => fetchApiPermissionState(graphFetch, target!),
    enabled: target !== null,
    // A mutation surface: always re-read on open, and never serve a snapshot
    // from a previous visit. Deliberately unlike the two list hooks.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  return {
    permissions: data?.permissions ?? [],
    servicePrincipalId: data?.servicePrincipalId ?? null,
    appRegistrationName: data?.appRegistrationName ?? null,
    isLoading,
    isFetching,
    error: error ? getErrorMessage(error) : null,
    refetch,
  };
}
