/**
 * API-permission resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch and returns rows. The pure projection rules live
 * in `lib/access/appPermissions.ts`.
 *
 * Two Graph constraints drive the shape of this module:
 *
 * - `appRoleAssignment` supports `$filter` on id, principalDisplayName and
 *   resourceId ONLY — NOT principalId — and there is no tenant-wide
 *   /appRoleAssignments collection. So the read has to be addressed per
 *   principal, via the navigation. (Pinned as a tripwire in the integration
 *   suite: if Microsoft ever adds the filter, that test goes red.)
 * - `oauth2PermissionGrant.clientId` is the service principal's OBJECT id, not
 *   its appId. Filtering on it is also what Microsoft documents as the way to
 *   minimise replication delay, so it is not merely convenient.
 *
 * Group membership is deliberately NOT walked here. Microsoft does not add app
 * roles to a token when they would arrive through a group, so an application
 * permission cannot be inherited — every row is a direct grant.
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { APP_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { buildAppRoleLookup, fetchResourceInfo } from "@/hooks/useEnterpriseApps";
import {
  buildAppPermissionRows,
  buildDelegatedGrantRows,
} from "@/lib/access/appPermissions";
import type {
  RawAppRoleAssignment,
  RawOauth2PermissionGrant,
} from "@/lib/access/appPermissions";
import type { AppPermissionGrant } from "@/types/access";

/**
 * Resolve the application permissions a service principal holds.
 *
 * `appRoleId` is only unique within its resource application, so names come
 * from a per-resource lookup — the same `buildAppRoleLookup` the Enterprise
 * Apps page uses, chunked 20 resources at a time.
 */
export async function resolveAppPermissions(
  graphFetch: GraphFetchFn,
  servicePrincipalId: string,
): Promise<AppPermissionGrant[]> {
  const assignments = await fetchAllPages<RawAppRoleAssignment>(
    graphFetch,
    `/servicePrincipals/${servicePrincipalId}/appRoleAssignments?$select=id,appRoleId,resourceId,resourceDisplayName&$top=999`,
    APP_READ_SCOPES,
  );
  if (assignments.length === 0) return [];

  const resourceIds = new Set(assignments.map((a) => a.resourceId));
  const [appRoleLookup, resourceById] = await Promise.all([
    buildAppRoleLookup(graphFetch, resourceIds),
    fetchResourceInfo(graphFetch, resourceIds),
  ]);
  return buildAppPermissionRows(assignments, appRoleLookup, resourceById);
}

/** Resolve the delegated permissions consented for a service principal. */
export async function resolveDelegatedGrants(
  graphFetch: GraphFetchFn,
  servicePrincipalId: string,
): Promise<AppPermissionGrant[]> {
  const grants = await fetchAllPages<RawOauth2PermissionGrant>(
    graphFetch,
    // clientId is the OBJECT id. Filtering on it is Microsoft's documented way
    // to minimise the replication delay on recent grants.
    `/oauth2PermissionGrants?$filter=clientId eq '${servicePrincipalId}'&$top=999`,
    APP_READ_SCOPES,
  );
  if (grants.length === 0) return [];

  const resourceById = await fetchResourceInfo(
    graphFetch,
    new Set(grants.map((g) => g.resourceId)),
  );
  return buildDelegatedGrantRows(grants, resourceById);
}

/**
 * Map an API-permission read failure to an actionable note.
 *
 * Both reads use Application.Read.All / Directory.Read.All, which the analyzer
 * already holds for the Entra plane — so a failure here is unusual and most
 * likely a consent that was narrowed after the fact.
 */
export function mapAppPermissionError(err: unknown): string {
  if (err instanceof GraphApiError && err.status === 403)
    return (
      "No permission to read this application's API permissions — the app " +
      "registration needs Application.Read.All with admin consent."
    );
  return `Couldn't load API permissions: ${getErrorMessage(err)}`;
}
