/**
 * Types for the Groups page "Where used" panel — the on-demand answer to
 * "what breaks if this group goes away?".
 */

/** One where-used data source: its rows plus an isolated error state, so a
 *  missing consent degrades one section instead of the whole panel. */
export interface WhereUsedSection<T> {
  items: T[];
  /** null = loaded fine; message = this section could not be read */
  error: string | null;
}

/** An app the group is assigned to (SSO / app access via group membership) */
export interface GroupAppAssignment {
  id: string;
  /** Display name of the application (inline on the appRoleAssignment) */
  resourceDisplayName: string;
  resourceId: string;
}

/** A directory role the group holds (role-assignable groups) */
export interface GroupDirectoryRoleRef {
  id: string;
  roleDisplayName: string;
  /** "/" = whole directory; anything else is an AU or app scope */
  directoryScopeId: string | null;
}

/** A PIM-for-Groups eligibility: who is eligible to become member/owner */
export interface GroupPimEligibilityRef {
  id: string;
  /** "member" | "owner" — which access the principal is eligible for */
  accessId: string;
  principalId: string;
  principalDisplayName: string | null;
}

/** A Conditional Access policy referencing the group */
export interface GroupCaPolicyRef {
  id: string;
  displayName: string;
  state: string;
  /** Whether the group is in the include or exclude condition */
  usage: "included" | "excluded";
}

/** A parent group this group is directly nested in */
export interface GroupParentRef {
  id: string;
  displayName: string;
  category: "security" | "m365" | "distribution";
}

/** The full where-used result for one group */
export interface GroupWhereUsed {
  appAssignments: WhereUsedSection<GroupAppAssignment>;
  directoryRoles: WhereUsedSection<GroupDirectoryRoleRef>;
  pimEligibility: WhereUsedSection<GroupPimEligibilityRef>;
  caPolicies: WhereUsedSection<GroupCaPolicyRef>;
  parentGroups: WhereUsedSection<GroupParentRef>;
}
