/**
 * Pure matching rules for the Groups "Where used" panel.
 *
 * Conditional Access policies have no reverse index ("which policies
 * reference group X?"), so the panel loads all policies once and matches
 * client-side. Kept pure so the matching is testable without Graph.
 */

import type { CaPolicy } from "@/types/conditionalAccess";
import type { GroupCaPolicyRef } from "@/types/groupWhereUsed";

/**
 * Find every Conditional Access policy that references the group in its
 * user conditions. A group can appear in include AND exclude of the same
 * policy (a misconfiguration worth surfacing) — that yields two rows.
 */
export function findCaPolicyReferences(
  policies: CaPolicy[],
  groupId: string
): GroupCaPolicyRef[] {
  const refs: GroupCaPolicyRef[] = [];
  for (const policy of policies) {
    const users = policy.conditions?.users;
    if (users?.includeGroups?.includes(groupId)) {
      refs.push({
        id: policy.id,
        displayName: policy.displayName,
        state: policy.state,
        usage: "included",
      });
    }
    if (users?.excludeGroups?.includes(groupId)) {
      refs.push({
        id: policy.id,
        displayName: policy.displayName,
        state: policy.state,
        usage: "excluded",
      });
    }
  }
  return refs;
}
