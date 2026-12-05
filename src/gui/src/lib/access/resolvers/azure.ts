/**
 * Azure RBAC resolver for the Access Analyzer (management plane).
 *
 * IMPURE: takes an ActiveTenantSession (ARM token audience) and returns rows.
 * The pure scope parsing lives in `lib/graph/arm.ts` (parseAzureScope).
 */

import type { ActiveTenantSession } from "@/contexts/TenantContext";
import { runResourceGraphQuery, parseAzureScope } from "@/lib/graph/arm";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { buildKeyVaultRows } from "@/lib/access/keyVaultAccess";
import type { RawKeyVaultPolicyRow } from "@/lib/access/keyVaultAccess";
import type { AccessAssignment, AccessVia } from "@/types/access";

/** One Azure RBAC role assignment row projected by the Resource Graph query. */
interface ArgRoleRow {
  id: string;
  scope: string;
  roleDefGuid?: string;
  principalId: string;
}

/** Role-definition GUID → display name row. */
interface ArgRoleDefRow {
  roleDefGuid: string;
  roleName?: string;
}

/** Subscription id → display-name row from the Resource Graph. */
export interface ArgSubscriptionRow {
  subscriptionId: string;
  name?: string;
}

/** Management-group id → display-name row from the Resource Graph. */
export interface ArgManagementGroupRow {
  mgId: string;
  displayName?: string;
}

/**
 * Resource Graph query: every Azure RBAC role assignment held by any of the
 * given principals. Role and scope NAMES are resolved via separate lookups
 * (below), NOT an in-query join — the leftouter join proved unreliable (every
 * role name came back null). Data-plane roles are not in `authorizationresources`,
 * so they are excluded by construction (the deliberate ceiling).
 */
function buildAzureRoleQuery(principalIds: string[]): string {
  const idList = principalIds.map((id) => `'${id}'`).join(", ");
  return `authorizationresources
| where type =~ 'microsoft.authorization/roleassignments'
| extend principalId = tostring(properties.principalId)
| where principalId in~ (${idList})
| project id,
    scope = tostring(properties.scope),
    roleDefGuid = tolower(tostring(split(tostring(properties.roleDefinitionId), '/')[-1])),
    principalId`;
}

/** Role-definition GUID → display name (built-in + custom), for role labelling. */
const AZURE_ROLE_DEFINITION_QUERY = `authorizationresources
| where type =~ 'microsoft.authorization/roledefinitions'
| project roleDefGuid = tolower(tostring(split(id, '/')[-1])), roleName = tostring(properties.roleName)
| distinct roleDefGuid, roleName`;

/** Subscription id → display name, for scope labelling (also T0 Protection's takeover preconditions). */
export const AZURE_SUBSCRIPTION_QUERY = `resourcecontainers
| where type =~ 'microsoft.resources/subscriptions'
| project subscriptionId = tolower(tostring(subscriptionId)), name`;

/** Management-group id → display name, for scope labelling (also T0 Protection's "Listed because"). */
export const AZURE_MANAGEMENT_GROUP_QUERY = `resourcecontainers
| where type =~ 'microsoft.management/managementgroups'
| project mgId = tolower(tostring(name)), displayName = tostring(properties.displayName)`;

/**
 * Resolve the Azure RBAC role assignments a principal holds — directly or
 * through any group it belongs to (nested included). One Resource Graph pass
 * over the tenant-root management group covers the whole MG → Sub → RG →
 * Resource hierarchy the signed-in account can read; role / subscription /
 * management-group names are then resolved via targeted lookups so no GUID is
 * shown where a display name exists (UX rule 1).
 */
export async function resolveAzureAccess(
  session: ActiveTenantSession,
  principalId: string,
  groupNameById: Map<string, string>,
): Promise<AccessAssignment[]> {
  const principalIds = [principalId, ...groupNameById.keys()];
  // The root management group is named with the tenant id; scoping the query
  // to it makes the Resource Graph traverse the entire hierarchy.
  const rootMg = session.account?.tenantId || session.tenant.id;
  const mgScope = rootMg ? [rootMg] : undefined;

  const rows = await runResourceGraphQuery<ArgRoleRow>(
    session,
    buildAzureRoleQuery(principalIds),
    mgScope,
  );
  if (rows.length === 0) return [];

  const parsedByRow = rows.map((r) => parseAzureScope(r.scope));
  const needSubs = parsedByRow.some((p) => p.level === "subscription");
  const needMgs = parsedByRow.some((p) => p.level === "managementGroup");

  // Resolve display names in parallel. Role names are always needed;
  // subscription / MG names only when such a scope actually appears.
  const [roleDefs, subs, mgs] = await Promise.all([
    // Role definitions are indexed at SUBSCRIPTION scope — under a
    // managementGroups scope `authorizationresources` returns assignments but
    // not definitions (which is why the earlier in-query join came back null).
    // Query them at the default (accessible-subscriptions) scope: built-in
    // roles live in every subscription, so their GUIDs resolve regardless.
    runResourceGraphQuery<ArgRoleDefRow>(session, AZURE_ROLE_DEFINITION_QUERY),
    needSubs
      ? runResourceGraphQuery<ArgSubscriptionRow>(
          session,
          AZURE_SUBSCRIPTION_QUERY,
          mgScope,
        )
      : Promise.resolve<ArgSubscriptionRow[]>([]),
    needMgs
      ? runResourceGraphQuery<ArgManagementGroupRow>(
          session,
          AZURE_MANAGEMENT_GROUP_QUERY,
          mgScope,
        )
      : Promise.resolve<ArgManagementGroupRow[]>([]),
  ]);

  const roleNames = new Map(
    roleDefs
      .filter((r) => r.roleName)
      .map((r): [string, string] => [r.roleDefGuid, r.roleName as string]),
  );
  const subNames = new Map(
    subs
      .filter((s) => s.name)
      .map((s): [string, string] => [s.subscriptionId, s.name as string]),
  );
  const mgNames = new Map(
    mgs
      .filter((m) => m.displayName)
      .map((m): [string, string] => [m.mgId, m.displayName as string]),
  );

  return rows.map((row, i) => {
    const parsed = parsedByRow[i];
    let scopeName = parsed.name;
    if (parsed.level === "subscription" && parsed.subscriptionId) {
      scopeName =
        subNames.get(parsed.subscriptionId.toLowerCase()) ??
        parsed.subscriptionId;
    } else if (parsed.level === "managementGroup" && parsed.managementGroupId) {
      scopeName =
        mgNames.get(parsed.managementGroupId.toLowerCase()) ??
        parsed.managementGroupId;
    }
    const via: AccessVia =
      row.principalId === principalId
        ? { kind: "direct" }
        : {
            kind: "group",
            groupId: row.principalId,
            groupName: groupNameById.get(row.principalId) ?? row.principalId,
          };
    return {
      key: `azure:${row.id}`,
      plane: "azure",
      roleId: row.roleDefGuid ?? "",
      roleName:
        roleNames.get(row.roleDefGuid ?? "") ??
        row.roleDefGuid ??
        "Unknown role",
      scopeLevel: parsed.level,
      scopeId: row.scope,
      scopeName,
      via,
      // Resource Graph shows only active assignments and cannot tell a standing one
      // from a PIM activation or a time-bound assignment, so the label reads "Active"
      // (stateText); PIM-eligible Azure roles are not in authorizationresources at all.
      state: "active-permanent",
      // Not on the T0–T2 scale: the Azure level is read from roleId at render and
      // export time (azureRoleLevel), so it never goes stale against the tier data.
      tier: null,
    };
  });
}

/** Map an Azure resolution failure to an actionable, plain-language note. */
export function mapAzureError(err: unknown): string {
  if (err instanceof GraphApiError) {
    if (err.status === 403)
      return "No Azure RBAC read access on the queried scopes — the signed-in account needs at least Reader.";
    if (err.status === 401)
      return "Azure access needs a one-time consent for the Azure Service Management API. Ask a Global Administrator to grant it on the app registration.";
  }
  const msg = getErrorMessage(err);
  if (/consent|interaction|popup|cancel|window/i.test(msg))
    return "Azure sign-in was cancelled or blocked. Click Analyze again to retry.";
  return `Couldn't load Azure role assignments: ${msg}`;
}

/**
 * Resource Graph query: every Key Vault access-policy entry held by any of the
 * given principals.
 *
 * `enableRbacAuthorization` is projected rather than filtered on, deliberately:
 * the pure builder drops RBAC vaults, and having the flag in the row makes that
 * decision testable instead of hidden in a KQL `where`. `mv-expand` fans the
 * policy array out to one row per (vault, policy) — one expand, well inside
 * ARG's limit of three.
 */
function buildKeyVaultPolicyQuery(principalIds: string[]): string {
  const idList = principalIds.map((id) => `'${id}'`).join(", ");
  return `resources
| where type =~ 'microsoft.keyvault/vaults'
| extend rbacEnabled = tobool(properties.enableRbacAuthorization)
| mv-expand policy = properties.accessPolicies
| extend policyObjectId = tostring(policy.objectId)
| where policyObjectId in~ (${idList})
| project id, name, resourceGroup, subscriptionId, rbacEnabled, policyObjectId,
    policyApplicationId = tostring(policy.applicationId),
    permKeys = policy.permissions.keys,
    permSecrets = policy.permissions.secrets,
    permCertificates = policy.permissions.certificates,
    permStorage = policy.permissions.storage
| order by id asc`;
}

/**
 * Resolve the Key Vault access policies a principal holds, directly or through
 * a group.
 *
 * This is the LEGACY per-vault permission model that predates Azure RBAC. It
 * lives on the vault resource, not in `Microsoft.Authorization`, which is why
 * resolveAzureAccess above can never see it — a principal can hold full secret
 * access to a vault while the Azure RBAC rows are empty.
 *
 * Rides the same ARM token and the same management-group scope as the Azure
 * plane, and its rows join that plane rather than forming a section of their
 * own (see lib/access/keyVaultAccess.ts for why they fit AccessAssignment).
 */
export async function resolveKeyVaultAccess(
  session: ActiveTenantSession,
  principalId: string,
  groupNameById: Map<string, string>,
): Promise<AccessAssignment[]> {
  const principalIds = [principalId, ...groupNameById.keys()];
  const rootMg = session.account?.tenantId || session.tenant.id;
  const rows = await runResourceGraphQuery<RawKeyVaultPolicyRow>(
    session,
    buildKeyVaultPolicyQuery(principalIds),
    rootMg ? [rootMg] : undefined,
  );
  return buildKeyVaultRows(rows, principalId, groupNameById);
}
