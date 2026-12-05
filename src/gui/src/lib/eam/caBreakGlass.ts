/**
 * Break-glass exclusion check.
 *
 * A break-glass account exists so somebody can still sign in when
 * Conditional Access goes wrong. That only works if every policy
 * excludes it — one policy that forgets is enough to lock the tenant
 * out, and nothing in the Entra portal shows the exclusion coverage
 * across policies. Reading it off the policy list by hand does not
 * scale: a tenant with a dozen policies easily carries several different
 * exclusion sets, and often only one account appears in all of them.
 *
 * THE TRAP this module exists to avoid: an account can be excluded two
 * ways — named directly in `excludeUsers`, or reached through a group
 * in `excludeGroups`. The IDemFlow default CA naming schema v1.0
 * mandates the SECOND form ("grp-ca-exclude-breakglass in every policy
 * — as a group, not as excludeUsers"), so a tenant that follows the
 * recommendation has an empty `excludeUsers` everywhere. A check that only looked at
 * `excludeUsers` would report a critical violation on every single
 * policy of a textbook-correct tenant. Group membership is resolved by
 * the caller and passed in; this module stays pure.
 *
 * `excludeRoles` is deliberately NOT considered — resolving "is this
 * account in a directory role" needs role-assignment reads and PIM
 * state, and a break-glass account excluded only by virtue of holding a
 * role is a fragile arrangement anyway. The finding text says so.
 */

import { isGuid } from "@/lib/guid";
import type { CaPolicy } from "@/types/conditionalAccess";

/** One break-glass account the admin declared, with its display name */
export interface BreakGlassAccount {
  id: string;
  /** Shown in findings — never make an admin resolve a GUID by hand */
  displayName: string;
  /**
   * Transitive group ids of this account. Resolved by the caller
   * (one `/users/{id}/transitiveMemberOf` read each) so the rules here
   * stay testable without a network stub.
   */
  groupIds: readonly string[];
}

/** How a policy covers one break-glass account */
export type BreakGlassCoverage = "direct" | "group" | "none";

/** One policy's coverage verdict for one account */
export interface BreakGlassGap {
  policyId: string;
  policyDisplayName: string;
  /** Accounts this policy does NOT exclude, in declaration order */
  missing: BreakGlassAccount[];
}

/**
 * How a single policy excludes a single account.
 *
 * The two valid forms are kept apart rather than collapsed to a
 * boolean: an account excluded directly is protected but deviates from
 * the convention, which is a different conversation from one that is
 * not excluded at all.
 */
export function coverageFor(
  policy: CaPolicy,
  account: BreakGlassAccount,
): BreakGlassCoverage {
  const users = policy.conditions.users;
  if (users?.excludeUsers?.includes(account.id)) return "direct";
  const excludedGroups = users?.excludeGroups ?? [];
  if (excludedGroups.some((g) => account.groupIds.includes(g))) return "group";
  return "none";
}

/**
 * Find every policy that fails to exclude at least one declared
 * break-glass account.
 *
 * Only policies that can actually lock somebody out are considered:
 * a `disabled` policy enforces nothing, so demanding an exclusion from
 * it would be noise. Report-only policies ARE checked — they are one
 * click away from enforcing, and an exclusion gap discovered at that
 * moment is exactly the lock-out this check prevents.
 */
export function findBreakGlassGaps(
  policies: readonly CaPolicy[],
  accounts: readonly BreakGlassAccount[],
): BreakGlassGap[] {
  if (accounts.length === 0) return [];

  const gaps: BreakGlassGap[] = [];
  for (const policy of policies) {
    if (policy.state === "disabled") continue;
    const missing = accounts.filter(
      (account) => coverageFor(policy, account) === "none",
    );
    if (missing.length === 0) continue;
    gaps.push({
      policyId: policy.id,
      policyDisplayName: policy.displayName,
      missing: [...missing],
    });
  }
  return gaps;
}

/** One account that some policy excludes, and how widely */
export interface ExcludedPrincipalUsage {
  /** Object id as it appears in the policy — may be a user or a group */
  id: string;
  /** How many policies name it in excludeUsers */
  directCount: number;
  /** How many policies name it in excludeGroups */
  groupCount: number;
}

/**
 * Inventory every principal that any policy excludes, with how often.
 *
 * This is the "or select" half of declaring break-glass accounts: the
 * admin picks from what the tenant actually excludes today rather than
 * pasting GUIDs. It doubles as the diagnosis, because the counts make
 * the inconsistency obvious: an account excluded from every policy next
 * to others excluded from only a few is the difference between a
 * break-glass account and an admin account somebody excluded once and
 * forgot.
 *
 * Sorted by total usage, descending: the real break-glass accounts sort
 * to the top. Keyword values ("GuestsOrExternalUsers") are left out: they
 * name no account, and declaring one would make the check look it up as
 * a user.
 */
export function inventoryExcludedPrincipals(
  policies: readonly CaPolicy[],
): ExcludedPrincipalUsage[] {
  const byId = new Map<string, ExcludedPrincipalUsage>();
  const bump = (id: string, key: "directCount" | "groupCount") => {
    const entry = byId.get(id) ?? { id, directCount: 0, groupCount: 0 };
    entry[key] += 1;
    byId.set(id, entry);
  };

  for (const policy of policies) {
    // Keywords only ever appear in the user arrays, never among groups.
    for (const id of (policy.conditions.users?.excludeUsers ?? []).filter(isGuid)) {
      bump(id, "directCount");
    }
    for (const id of policy.conditions.users?.excludeGroups ?? []) {
      bump(id, "groupCount");
    }
  }

  return [...byId.values()].sort(
    (a, b) =>
      b.directCount + b.groupCount - (a.directCount + a.groupCount) ||
      a.id.localeCompare(b.id),
  );
}
