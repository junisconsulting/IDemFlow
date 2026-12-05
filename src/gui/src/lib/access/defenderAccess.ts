/**
 * Mapping for the Access Analyzer's Microsoft Defender plane.
 *
 * Defender XDR Unified RBAC has a clean per-user reverse index in Microsoft
 * Graph (beta): /roleManagement/defender/roleAssignments returns every
 * assignment as { roleDefinitionId, principalIds[], appScopeIds[],
 * directoryScopeIds[] }. `principalIds` are the DIRECTLY assigned users and
 * security groups, so — exactly like the Entra plane — a role a user holds
 * through a group is resolved by intersecting the assignment's principals with
 * the user's transitive group set (reused from the Entra plane's step 1).
 *
 * This plane reports only the UNIFIED RBAC model. Legacy per-workload Defender
 * RBAC (MDE device-group roles, MDI/MDCA scoped roles) and Purview-governed
 * experiences are out of scope, and the privileged Entra Security roles that
 * also grant Defender access appear in the Entra plane, not here.
 *
 * Kept pure: every rule is decided without a network call, so it is testable.
 */

import type {
  AccessAssignment,
  AccessScopeLevel,
  AccessVia,
} from "@/types/access";

/** One raw Defender Unified RBAC assignment (unifiedRoleAssignmentMultiple). */
export interface RawDefenderAssignment {
  roleDefinitionId: string;
  /** Users and/or security groups the role is assigned to, directly. */
  principalIds?: string[] | null;
  /** Workload / data-source scope ("/" = all; e.g. "Mdi", a device-group id). */
  appScopeIds?: string[] | null;
  /** Directory scope ("/" = whole directory). */
  directoryScopeIds?: string[] | null;
}

/**
 * The one workload code confirmed in Microsoft's docs. Everything else passes
 * through raw — fine-grained Defender scope decoding is intentionally coarse
 * (see backlog P11); the point of the row is the role and the path, not the
 * exact data-source scope.
 */
const WORKLOAD_LABELS: Record<string, string> = {
  Mdi: "Defender for Identity",
};

/**
 * Turn a Defender assignment's scope arrays into a single scope descriptor.
 * "/" (or nothing) means the role is not scoped to a specific workload or data
 * source — it applies across the Defender estate, so it reads as tenant scope.
 */
function describeScope(
  appScopeIds: string[] | null | undefined,
  directoryScopeIds: string[] | null | undefined,
): { scopeLevel: AccessScopeLevel; scopeId: string; scopeName?: string } {
  const scoped = [...(appScopeIds ?? []), ...(directoryScopeIds ?? [])].filter(
    (s) => s && s !== "/",
  );
  if (scoped.length === 0) return { scopeLevel: "tenant", scopeId: "/" };
  return {
    scopeLevel: "other",
    scopeId: scoped.join("|"),
    scopeName: scoped.map((s) => WORKLOAD_LABELS[s] ?? s).join(", "),
  };
}

/**
 * Build every Defender row for one user: keep an assignment only where the user
 * is a direct principal or a member of an assigned group, and emit one row per
 * path (direct + each matched group). Defender RBAC has no PIM equivalent, so
 * every row is standing; Defender role ids are not Entra role-template ids, so
 * the tier data cannot classify them (tier stays null, like Fabric).
 */
export function buildDefenderRows(
  assignments: RawDefenderAssignment[],
  roleNameById: Map<string, string>,
  transitiveGroupsById: Map<string, string>,
  userId: string,
): AccessAssignment[] {
  // Keyed to collapse the rare case of two assignment records that resolve to
  // the same role + scope + path — a duplicate React key would otherwise slip in.
  const byKey = new Map<string, AccessAssignment>();

  for (const a of assignments) {
    const principals = a.principalIds ?? [];
    const isDirect = principals.includes(userId);
    const matchedGroups = principals.filter((id) =>
      transitiveGroupsById.has(id),
    );
    if (!isDirect && matchedGroups.length === 0) continue;

    const roleName = roleNameById.get(a.roleDefinitionId) ?? a.roleDefinitionId;
    const { scopeLevel, scopeId, scopeName } = describeScope(
      a.appScopeIds,
      a.directoryScopeIds,
    );

    const vias: AccessVia[] = [];
    if (isDirect) vias.push({ kind: "direct" });
    for (const gid of matchedGroups) {
      vias.push({
        kind: "group",
        groupId: gid,
        groupName: transitiveGroupsById.get(gid) ?? gid,
      });
    }

    for (const via of vias) {
      const viaKey = via.kind === "direct" ? "direct" : via.groupId;
      const key = `defender:${a.roleDefinitionId}:${scopeId}:${viaKey}`;
      if (byKey.has(key)) continue;
      byKey.set(key, {
        key,
        plane: "defender",
        roleId: a.roleDefinitionId,
        roleName,
        scopeLevel,
        scopeId,
        scopeName,
        via,
        state: "active-permanent",
        tier: null,
      });
    }
  }

  return [...byKey.values()].sort((x, y) =>
    x.roleName.localeCompare(y.roleName),
  );
}
