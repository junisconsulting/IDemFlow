/**
 * API-permission rules for the Access Analyzer. Pure — no I/O.
 *
 * Turns raw app-role assignments and OAuth2 permission grants into the rows the
 * Application permissions and Delegated permissions sections render.
 *
 * Two Graph facts shape everything here:
 *
 * - `appRoleId` is only unique WITHIN its resource application, so a permission
 *   name can only be resolved through a per-resource lookup. An unresolvable id
 *   yields the raw GUID rather than being dropped: an unnamed permission is
 *   still a permission, and hiding it would under-report access.
 * - `oauth2PermissionGrant.scope` is one space-separated STRING, not a list, and
 *   Graph emits one grant object per (client, resource, user) tuple. So a single
 *   client with tenant-wide consent plus 500 per-user consents arrives as 501
 *   objects that flatten into a handful of distinct permissions.
 */

import { applicationPermissionTier } from "@/lib/tiering/roleTiering";
import type { AppPermissionGrant } from "@/types/access";

/** Raw appRoleAssignment as returned by Graph — both fields are GUIDs. */
export interface RawAppRoleAssignment {
  id: string;
  appRoleId: string;
  resourceId: string;
  resourceDisplayName?: string;
}

/** Raw oauth2PermissionGrant as returned by Graph. */
export interface RawOauth2PermissionGrant {
  id: string;
  clientId: string;
  consentType?: string;
  principalId?: string | null;
  resourceId: string;
  /** Space-separated permission values, e.g. "Mail.Read User.Read". */
  scope?: string | null;
}

/** What a resource service principal is called, for labelling. */
export interface ResourceInfo {
  displayName?: string;
  appId?: string;
}

/**
 * An appRoleId of all zeros means "assigned to the application without a
 * specific role" — Entra's way of recording that the assignment exists but
 * grants no named permission.
 */
export const NO_ROLE_ID = "00000000-0000-0000-0000-000000000000";

/** Label for the all-zero role, shown instead of a GUID (UX rule 1). */
export const NO_ROLE_LABEL = "Assigned without a specific role";

/** Resource label, falling back to the client id and then the object id. */
function resourceName(
  resourceId: string,
  fallback: string | undefined,
  info: ResourceInfo | undefined,
): string {
  return info?.displayName ?? fallback ?? info?.appId ?? resourceId;
}

/**
 * Build the Application permissions rows.
 *
 * `appRoleLookup` maps resource object id → appRoleId → permission value, the
 * shape `buildAppRoleLookup` already produces for the Enterprise Apps page.
 */
export function buildAppPermissionRows(
  assignments: readonly RawAppRoleAssignment[],
  appRoleLookup: Map<string, Map<string, string>>,
  resourceById: Map<string, ResourceInfo>,
): AppPermissionGrant[] {
  const rows = assignments.map((a): AppPermissionGrant => {
    const resolved = appRoleLookup.get(a.resourceId)?.get(a.appRoleId);
    // An unresolved id still shows: the assignment exists either way, and a
    // dropped row would read as "this permission was never granted".
    const permission =
      a.appRoleId === NO_ROLE_ID ? NO_ROLE_LABEL : (resolved ?? a.appRoleId);
    const resourceAppId = resourceById.get(a.resourceId)?.appId;
    return {
      key: `app-perm:${a.id}`,
      permissionType: "application",
      permission,
      resourceId: a.resourceId,
      resourceAppId,
      resourceDisplayName: resourceName(
        a.resourceId,
        a.resourceDisplayName,
        resourceById.get(a.resourceId),
      ),
      // Matched by appRole id on Microsoft Graph only, so an unnamed permission
      // still gets its tier and another API's same-named one never does.
      tier: applicationPermissionTier(resourceAppId, { id: a.appRoleId, name: resolved }),
    };
  });

  return rows.sort(comparePermissionRows);
}

/**
 * Build the Delegated permissions rows.
 *
 * One row per (resource, permission, consentType) rather than per grant object:
 * Graph returns a separate grant for every user who consented individually, and
 * a row per user would be hundreds of lines of bare object ids. Per-user
 * consents collapse into one row carrying how many users are behind it, which
 * is the fact an admin actually acts on.
 */
export function buildDelegatedGrantRows(
  grants: readonly RawOauth2PermissionGrant[],
  resourceById: Map<string, ResourceInfo>,
): AppPermissionGrant[] {
  // key -> row under construction, plus the distinct users behind a per-user row
  const byKey = new Map<
    string,
    { row: AppPermissionGrant; users: Set<string> }
  >();

  for (const grant of grants) {
    // `Principal` is the only other documented value; anything unexpected is
    // treated as per-user, which is the narrower and therefore safer reading.
    const consentType =
      grant.consentType === "AllPrincipals" ? "AllPrincipals" : "Principal";

    // The scope string is whitespace-separated and routinely arrives with
    // leading/trailing spaces; split on runs so an empty segment never becomes
    // a phantom permission.
    for (const permission of (grant.scope ?? "").trim().split(/\s+/)) {
      if (!permission) continue;

      const key = `delegated:${grant.resourceId}:${permission}:${consentType}`;
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          row: {
            key,
            permissionType: "delegated",
            permission,
            resourceId: grant.resourceId,
            resourceAppId: resourceById.get(grant.resourceId)?.appId,
            resourceDisplayName: resourceName(
              grant.resourceId,
              undefined,
              resourceById.get(grant.resourceId),
            ),
            consentType,
            // No tier: the same permission name carries different risk
            // delegated than as an application permission.
            tier: null,
          },
          users: new Set<string>(),
        };
        byKey.set(key, entry);
      }
      if (consentType === "Principal" && grant.principalId) {
        entry.users.add(grant.principalId);
      }
    }
  }

  const rows = [...byKey.values()].map(({ row, users }) =>
    row.consentType === "Principal" && users.size > 0
      ? { ...row, userCount: users.size }
      : row,
  );
  return rows.sort(comparePermissionRows);
}

/** Resource first, then permission — the order an admin scans them in. */
function comparePermissionRows(
  a: AppPermissionGrant,
  b: AppPermissionGrant,
): number {
  return (
    a.resourceDisplayName.localeCompare(b.resourceDisplayName) ||
    a.permission.localeCompare(b.permission)
  );
}
