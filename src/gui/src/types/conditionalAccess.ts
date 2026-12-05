/**
 * Types for Conditional Access policy data from Graph API.
 * Used for the CA Audit page to compare tenant policies against the per-tier expectations.
 */

/** A Conditional Access policy from Graph API */
export interface CaPolicy {
  id: string;
  displayName: string;
  /** Current state of the policy */
  state: "enabled" | "disabled" | "enabledForReportingButNotEnforced";
  /** The admin's own description; null or absent when none was written */
  description?: string | null;
  createdDateTime: string;
  modifiedDateTime: string;
  /** Conditions: who, what, where */
  conditions: CaPolicyConditions;
  /** Grant controls: what is required */
  grantControls: CaPolicyGrantControls | null;
  /** Session controls */
  sessionControls: CaPolicySessionControls | null;
}

/**
 * Guest and external user scope (conditionalAccessGuestsOrExternalUsers) —
 * the current schema's replacement for the "GuestsOrExternalUsers" keyword.
 */
export interface CaGuestsOrExternalUsers {
  /** Comma-separated kinds, e.g. "internalGuest,b2bCollaborationGuest" */
  guestOrExternalUserTypes?: string;
  /** `all` B2B tenants, or `enumerated` ones listed in `members` */
  externalTenants?: { membershipKind?: string; members?: string[] } | null;
}

/** Conditions block of a CA policy */
export interface CaPolicyConditions {
  /** Users and groups included/excluded */
  users?: {
    includeUsers?: string[];
    excludeUsers?: string[];
    includeGroups?: string[];
    excludeGroups?: string[];
    includeRoles?: string[];
    excludeRoles?: string[];
    includeGuestsOrExternalUsers?: CaGuestsOrExternalUsers | null;
    excludeGuestsOrExternalUsers?: CaGuestsOrExternalUsers | null;
  };
  /** Applications targeted */
  applications?: {
    includeApplications?: string[];
    excludeApplications?: string[];
    /** Authentication contexts (e.g. "c1") this policy enforces */
    includeAuthenticationContextClassReferences?: string[];
  };
  /** Location conditions */
  locations?: {
    includeLocations?: string[];
    excludeLocations?: string[];
  };
  /** Risk levels */
  userRiskLevels?: string[];
  signInRiskLevels?: string[];
  /** Client app types */
  clientAppTypes?: string[];
}

/** Grant controls block */
export interface CaPolicyGrantControls {
  operator?: "AND" | "OR";
  builtInControls?: string[];
  authenticationStrength?: {
    id: string;
    displayName?: string;
  };
}

/** Session controls block */
export interface CaPolicySessionControls {
  signInFrequency?: {
    value: number;
    type: "hours" | "days";
    isEnabled: boolean;
  };
  persistentBrowser?: {
    mode: "always" | "never";
    isEnabled: boolean;
  };
}

/** State label mapping for display */
export const CA_STATE_LABEL: Record<CaPolicy["state"], string> = {
  enabled: "Enforced",
  disabled: "Disabled",
  enabledForReportingButNotEnforced: "Report-Only",
};

/** Summary statistics for all CA policies */
export interface CaPolicySummary {
  total: number;
  enforced: number;
  reportOnly: number;
  disabled: number;
  /** How many of the 195 CA policy slots are used */
  budgetUsed: number;
  budgetRemaining: number;
}

/**
 * A named location from `/identity/conditionalAccess/namedLocations`, read in
 * full: IP ranges carry `ipRanges` and `isTrusted`, countries carry
 * `countriesAndRegions`, `includeUnknownCountriesAndRegions` and
 * `countryLookupMethod`; `@odata.type` tells the kinds apart.
 */
export interface CaNamedLocation {
  id: string;
  displayName?: string | null;
  "@odata.type"?: string;
  isTrusted?: boolean | null;
  ipRanges?: { cidrAddress?: string | null }[] | null;
  countriesAndRegions?: string[] | null;
  includeUnknownCountriesAndRegions?: boolean | null;
  countryLookupMethod?: string | null;
}
