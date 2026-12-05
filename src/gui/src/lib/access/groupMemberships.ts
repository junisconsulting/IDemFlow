/**
 * Mapping for the Access Analyzer's group-memberships section.
 *
 * Graph answers "which groups is this user a DIRECT member of?" from
 * `/users/{id}/memberOf/microsoft.graph.group`. This module turns that raw list
 * into the ordered view the table renders. Kept pure so the classification and
 * ordering are testable without Graph.
 *
 * Direct only, by design: the transitive read that feeds role attribution stays
 * separate. Nested (group-in-group) membership would only add noise to this
 * list.
 */

import type { GroupMembership } from "@/types/access";

/** The fields this section reads off each group. */
export interface RawMemberGroup {
  id: string;
  displayName?: string | null;
  groupTypes?: string[] | null;
  securityEnabled?: boolean | null;
  isAssignableToRole?: boolean | null;
  onPremisesSyncEnabled?: boolean | null;
}

/**
 * Turn the raw membership list into the display rows, ordered by name.
 *
 * The category uses the same three-way split the ownership plane applies
 * (see `detailFor` in ownedObjects.ts), kept identical so a group reads the
 * same wherever it appears. Dynamic and on-prem are orthogonal flags, not
 * categories — a group can be a dynamic Microsoft 365 group, or an on-prem
 * synced security group — so they ride as their own booleans.
 */
export function buildGroupMembershipRows(
  raw: RawMemberGroup[],
): GroupMembership[] {
  return raw
    .map((g): GroupMembership => ({
      key: `group:${g.id}`,
      id: g.id,
      // Never render a bare GUID as the primary label (UX rule 1) — but a
      // nameless group still has to be visible, so fall back rather than drop.
      displayName: g.displayName?.trim() || g.id,
      category: g.groupTypes?.includes("Unified")
        ? "Microsoft 365"
        : g.securityEnabled
          ? "Security"
          : "Distribution",
      isAssignableToRole: !!g.isAssignableToRole,
      isDynamic: g.groupTypes?.includes("DynamicMembership") ?? false,
      isOnPremSynced: !!g.onPremisesSyncEnabled,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}
