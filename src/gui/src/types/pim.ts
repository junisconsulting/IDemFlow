/**
 * Types for Privileged Identity Management (PIM) data from Graph API.
 * Covers role eligibility schedules, active assignments, and role management policies.
 */

/** A PIM eligible role assignment (user is eligible but not yet activated) */
export interface PimEligibleAssignment {
  id: string;
  /** The directory role definition ID */
  roleDefinitionId: string;
  /** Display name of the directory role */
  roleDisplayName?: string;
  /** The principal (user/group) holding the eligible assignment */
  principalId: string;
  principalDisplayName?: string;
  principalType?: "user" | "group" | "servicePrincipal";
  /** Scope: "/" for tenant-wide, AU id for scoped */
  directoryScopeId: string;
  /** Whether this is a permanent eligible assignment */
  scheduleInfo?: {
    startDateTime: string;
    expiration?: {
      type: "afterDateTime" | "afterDuration" | "noExpiration";
      endDateTime?: string;
    };
  };
  /** Assignment status */
  status?: string;
}

/** A currently active PIM role assignment (user has activated) */
export interface PimActiveAssignment {
  id: string;
  roleDefinitionId: string;
  roleDisplayName?: string;
  principalId: string;
  principalDisplayName?: string;
  principalType?: "user" | "group" | "servicePrincipal";
  directoryScopeId: string;
  /** How the assignment was created */
  assignmentType: "Assigned" | "Activated";
  /** "Direct" or "Group" (held through a role-assignable group) */
  memberType?: string;
  /** End of the assignment or activation; null when it never ends */
  endDateTime: string | null;
  status?: string;
}

/**
 * A durable PIM activation record — the last time a principal
 * self-activated a specific role at a specific scope.
 *
 * Microsoft Graph only retains self-activation requests for ~30 days,
 * so this data is persisted by the backend (`/api/pim-activation-history/:tenantId`)
 * and accumulated over time. See `usePimActivationHistory`.
 */
export interface PimActivationRecord {
  principalId: string;
  roleDefinitionId: string;
  /** Scope the role was activated at ("/" for tenant-wide) */
  directoryScopeId: string;
  /** ISO timestamp of the most recent observed self-activation */
  lastActivationDateTime: string;
  /** ISO timestamp of when the backend last updated this record */
  observedAt: string;
}

/** PIM role management policy settings for a specific role */
export interface PimRolePolicy {
  id: string;
  /** The role definition this policy applies to */
  roleDefinitionId: string;
  roleDisplayName?: string;
  /** Scope: "/" for tenant-wide */
  scopeId: string;
  scopeType: string;
  /** Activation rules */
  activationMaxDurationHours?: number;
  activationRequireMfa?: boolean;
  activationRequireJustification?: boolean;
  activationRequireTicket?: boolean;
  activationRequireApproval?: boolean;
  /**
   * Authentication context required on activation: its claim value (e.g. "c1")
   * when the rule is enabled, null when the rule is present but disabled,
   * undefined when the policy carries no such rule.
   */
  activationAuthenticationContext?: string | null;
  /** Eligible assignment rules */
  eligibleAssignmentMaxDurationDays?: number;
  eligibleAssignmentPermanentAllowed?: boolean;
  /** Active assignment rules */
  activeAssignmentMaxDurationDays?: number;
  activeAssignmentPermanentAllowed?: boolean;
  activeAssignmentRequireJustification?: boolean;
}

/** Summary of PIM assignments for display */
export interface PimSummary {
  /** Total eligible assignments across all roles */
  totalEligible: number;
  /** Total active assignments (both permanent and activated) */
  totalActive: number;
  /** Permanent active assignments held directly by users (an anti-pattern, except Break Glass) */
  permanentActive: number;
  /** Currently activated (time-limited) assignments */
  currentlyActivated: number;
  /** Roles with eligible assignments */
  rolesWithEligible: number;
  /** Roles with permanent active assignments */
  rolesWithPermanentActive: number;
}
