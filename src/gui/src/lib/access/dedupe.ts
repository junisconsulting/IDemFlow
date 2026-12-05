/**
 * Collapse the redundant "eligible" row that appears when a user has activated
 * (or permanently holds) a role they are also PIM-eligible for.
 *
 * PIM eligibility and activation are the same grant seen from two endpoints:
 * once you activate an eligibility, the role shows up BOTH as active
 * (roleAssignments) AND as eligible (roleEligibilityScheduleInstances). Showing
 * both is technically correct but confusing — the eligible line adds nothing
 * once the role is already active on that scope via that path. So we drop the
 * eligible row whenever an active row (permanent or PIM-activated) exists for
 * the same role + scope + grant path.
 */

import type { AccessAssignment, AccessVia } from "@/types/access";

/** Identity of a grant path: direct on the user, or a specific group. */
function viaKey(via: AccessVia): string {
  return via.kind === "direct" ? "direct" : via.groupId;
}

/**
 * role + scope + path — the granularity at which active shadows eligible, and
 * the same identity the user-vs-user comparison merges two people's grants on
 * (see `compareAccess.ts`), so both features agree on what "the same grant" is.
 */
export function grantKey(a: AccessAssignment): string {
  return `${a.roleId}|${a.scopeId}|${viaKey(a.via)}`;
}

/**
 * Return the assignments with each eligible row removed when the same role is
 * already active on the same scope via the same path. Non-eligible rows and
 * eligible rows with no active counterpart pass through unchanged.
 */
export function suppressActivatedEligibles(
  assignments: AccessAssignment[],
): AccessAssignment[] {
  const activeKeys = new Set(
    assignments.filter((a) => a.state !== "eligible").map(grantKey),
  );
  return assignments.filter(
    (a) => a.state !== "eligible" || !activeKeys.has(grantKey(a)),
  );
}
