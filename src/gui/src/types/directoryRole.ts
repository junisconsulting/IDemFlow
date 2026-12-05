/**
 * Types for Directory Role Assignment data from Graph API.
 * Covers ALL role assignments (PIM-managed AND direct/permanent),
 * with principal resolution and tier classification.
 */

import type { Tier } from "@/lib/tiers";

/** A directory role assignment from /roleManagement/directory/roleAssignments */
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
  /**
   * Assignment method detected:
   * - "direct-user": User directly assigned (anti-pattern for T0/T1)
   * - "via-group": Assigned through a group
   * - "service-principal": SP assigned
   */
  assignmentMethod: "direct-user" | "via-group" | "service-principal";
  /** Whether this is likely a PIM-managed assignment */
  isPimManaged: boolean;
}

/** Summary statistics for the role assignments overview */
export interface RoleAssignmentSummary {
  /** Total role assignments in the tenant */
  totalAssignments: number;
  /** Assignments to users directly (not via group) */
  directUserAssignments: number;
  /** Assignments via groups */
  groupAssignments: number;
  /** Assignments to service principals */
  spAssignments: number;
  /** Global Admin assignment count */
  globalAdminCount: number;
  /** Direct user assignments to T0/T1 roles (anti-pattern) */
  directUserT0T1Count: number;
  /** Direct user assignments whose role's tier is Unknown: each could be T0/T1 */
  directUserUnknownTierCount: number;
}
