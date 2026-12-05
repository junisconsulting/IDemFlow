import type { Tier } from "@/lib/tiers";

/** A directory group from Graph API with every field the Groups page reads.
 *  Models ALL groups in the tenant (security, Microsoft 365, distribution),
 *  not only naming-convention ones. */
export interface DirectoryGroup {
  id: string;
  displayName: string;
  description: string | null;
  /** True for groups that can be assigned Entra directory roles */
  isAssignableToRole: boolean;
  /** Group types from Graph API ("Unified", "DynamicMembership") */
  groupTypes: string[];
  securityEnabled: boolean;
  mailEnabled: boolean;
  mailNickname: string;
  /** Primary SMTP address (Microsoft 365 / distribution groups) */
  mail: string | null;
  /** UTC creation timestamp */
  createdDateTime: string;
  /** Dynamic membership rule (dynamic groups only) */
  membershipRule: string | null;
  /** "On" while the dynamic rule is evaluated; "Paused" means memberships silently drift */
  membershipRuleProcessingState: string | null;
  /** "Public" | "Private" for Microsoft 365 groups */
  visibility: string | null;
  /** Lifecycle-policy expiration timestamp (Microsoft 365 groups under a policy) */
  expirationDateTime: string | null;
  /** Last lifecycle renewal timestamp */
  renewedDateTime: string | null;
  /** True when synchronized from on-premises AD — not editable in the cloud */
  onPremisesSyncEnabled: boolean | null;
  /** Contains "Team" when the group backs a Microsoft Teams team */
  resourceProvisioningOptions: string[];
  /** Group-based licensing assignments */
  assignedLicenses: { skuId: string }[];
  /** True when Entra blocks adding other groups as members of this group.
   *  Security groups only — null where the property does not apply.
   *  Set at group creation only, so this is read-only for us. */
  disableNesting: boolean | null;
}

/** A group owner resolved during enrichment (user or service principal) */
export interface GroupOwner {
  id: string;
  displayName: string;
  /** Only set for user owners — service principals have none */
  userPrincipalName: string | null;
  /** Routable address for owner notifications. Distinct from the UPN: a UPN
   *  is not guaranteed to be a mailbox, and a service-principal owner has
   *  neither. Null means this owner cannot be notified. */
  mail: string | null;
}

/**
 * One family of group names — the token directly after the `grp-` prefix.
 *
 * A family is what the old schema called the paradigm plus the platform, and
 * it decides the grammar of everything after it. Workload families carry a
 * trailing role segment; purpose families (`persona`, `lic`, …) do not, which
 * is why the flag is data rather than a hardcoded branch.
 */
export interface GroupNameFamily {
  /** Token after the prefix. May span several segments, e.g. `ca-exclude`. */
  token: string;
  /** Human-readable name for dropdowns and table cells */
  label: string;
  /** Whether the last segment is a role name */
  hasRole: boolean;
  /** Fewest scope segments a conformant name must carry */
  minScopeSegments: number;
}

/**
 * A role name permitted in the last segment.
 *
 * Keyed on the family, not the name alone: `owner` is T0 on an Azure scope and
 * T1 on a SharePoint site. Deriving the tier from the role name alone would
 * silently under-classify every SharePoint owner group — and the tier drives
 * the delete-confirmation warning level.
 */
export interface GroupRole {
  name: string;
  /** Family token this role belongs to */
  family: string;
  tier: Tier;
}

/**
 * The naming convention as data.
 *
 * Shipped as `DEFAULT_GROUP_NAMING_CONVENTION` and overridable instance-wide,
 * mirroring how `lib/eam/caNaming.ts` treats the CA schema.
 *
 * The prefix and separator are NOT here. They are module constants in
 * `lib/naming.ts` because each has exactly one legal value: the prefix is
 * the Graph `$filter` T0 Protection's naming check runs on, and the separator
 * is baked into every family token (`ca-exclude`) and into the longest-token
 * match. Offering them as config bought nothing and let a scripted PUT make
 * every group in the tenant unparseable. The tiers stay fixed too — the
 * T0–T2 scale, and `parsed.tier` drives the delete-confirmation warning.
 */
export interface GroupNamingConvention {
  families: GroupNameFamily[];
  /** Allowlisted trailing suffixes, e.g. `readonly` */
  suffixes: string[];
  roles: GroupRole[];
}

/**
 * A single naming problem.
 *
 * `advisory` covers the one case the convention deliberately permits: a custom
 * role that is not in the reference table. It warns but does not make the name
 * invalid, because custom Azure roles are explicitly allowed.
 */
export interface GroupNameViolation {
  /** Which part of the name is at fault, or null for whole-name problems */
  segment: "prefix" | "family" | "scope" | "role" | "suffix" | null;
  message: string;
  severity: "error" | "advisory";
}

/** Parsed naming convention segments from a group displayName */
export interface ParsedGroupName {
  /** True when the name carries no `error`-severity violation */
  valid: boolean;
  /** Family token, e.g. `az` or `ca-exclude` */
  family: string | null;
  /** Everything between the family and the role name */
  scope: string | null;
  /** Role name as a contiguous word — null for families without a role */
  roleName: string | null;
  /** Optional suffix (`readonly`, `external`) */
  suffix: string | null;
  /** Derived from the (family, role) pair, never parsed from the name */
  tier: Tier | null;
  violations: GroupNameViolation[];
}

/** Summary statistics for the groups overview */
export interface GroupStats {
  /** Total groups loaded (all types) */
  total: number;
  /** Naming-convention groups (grp-*) */
  managedCount: number;
  /** Groups outside the naming convention */
  unmanagedCount: number;
  /** Groups per naming family (`az`, `persona`, …) */
  perFamily: Record<string, number>;
  /** Role-assignable groups count (toward 500 limit) */
  roleAssignableCount: number;
  /** On-prem synced groups in the current result set */
  syncedCount: number;
  /** Groups with a known member/owner enrichment result */
  enrichedCount: number;
  /** Groups with zero owners (among enriched) */
  ownerlessCount: number;
  /** Groups whose owners could not be read (failed or past the cap) */
  ownersUncheckedCount: number;
  /** Groups with zero members (among enriched) */
  emptyCount: number;
  /** Groups whose member count could not be read (failed or past the cap) */
  membersUncheckedCount: number;
  /** Groups per tier */
  perTier: Record<string, number>;
}

/** Payload for creating a new security group via Graph API */
export interface CreateGroupPayload {
  displayName: string;
  description: string;
  mailEnabled: false;
  mailNickname: string;
  securityEnabled: true;
  isAssignableToRole?: boolean;
  groupTypes: [];
}
