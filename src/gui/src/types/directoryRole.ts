/**
 * Types for Directory Role Assignment data from Graph API.
 * Covers ALL role assignments (permanent, time-bound, activated and eligible),
 * with principal resolution and tier classification.
 */

import type { Tier } from "@/lib/tiers";

/** An active role assignment (roleAssignments) or an eligibility (roleEligibilityScheduleInstances) */
export interface DirectoryRoleAssignment {
  id: string;
  /** The role definition ID (= the role template id for built-in roles, the tier data's key) */
  roleDefinitionId: string;
  /** Display name of the role (resolved via $expand) */
  roleDisplayName?: string;
  /** Whether the role is built in (the expanded role definition's isBuiltIn; a custom role is false) */
  isBuiltInRole: boolean;
  /** The assigned principal ID */
  principalId: string;
  /** Display name of the principal (resolved via $expand) */
  principalDisplayName?: string;
  /** Type of the principal */
  principalType: "user" | "group" | "servicePrincipal";
  /** Scope: "/" for tenant-wide, AU objectId for scoped */
  directoryScopeId: string;
}

/**
 * How an assignment holds its role (spec role-assignment-state, decision 4): from PIM's schedule
 * instances for an active assignment, `eligible` for an eligibility. `unknown` carries why.
 */
export type AssignmentState =
  | { kind: "permanent" }
  | { kind: "until"; endDateTime: string }
  | { kind: "activated" }
  | { kind: "eligible" }
  | { kind: "unknown"; reason: string };

/** Enriched assignment with tier classification and governance analysis */
export interface EnrichedRoleAssignment extends DirectoryRoleAssignment {
  /**
   * Tier of the assigned role: null = Unclassified (a role not in the tier data, and every custom
   * role but one that can consent to a T0 Graph application permission, ADR 0025); undefined =
   * Unknown, a custom role whose verdict could not be read.
   */
  tier: Tier | null | undefined;
  /** Whether this principal is a managed group (grp-* naming convention) */
  isManagedGroup: boolean;
  /** Permanent, time-bound, activated, eligible or unknown */
  state: AssignmentState;
  /** A break-glass account declared under CA governance; undefined while that list is unread or unreadable */
  isBreakGlass: boolean | undefined;
}

/** Summary statistics for the role assignments overview (active and eligible rows) */
export interface RoleAssignmentSummary {
  /** Every row: active and eligible assignments */
  totalAssignments: number;
  /** Rows held by groups */
  groupAssignments: number;
  /** Rows held by service principals */
  spAssignments: number;
  /** Global Administrator accounts, and how many hold it permanently or (only) eligible */
  globalAdmin: { total: number; permanent: number; eligible: number };
  /** Permanent T0/T1 rows of users who are not declared break-glass accounts (the warning) */
  permanentT0T1UserCount: number;
  /** T0/T1 rows of such users whose state is Unknown: each may be permanent */
  possiblyPermanentT0T1UserCount: number;
  /** Rows of such users, Permanent or Unknown, whose role's tier is Unknown: each could be T0/T1 */
  unknownTierUserCount: number;
}
