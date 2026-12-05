/**
 * Types for the Access Analyzer (/access).
 *
 * Answers, for ONE picked principal, the operational question the flat
 * Role Assignments list cannot: which role does it hold, directly
 * or indirectly (through which group), on which scope — across planes.
 *
 * Seven planes are populated today: `entra` (Tenant / Administrative Unit
 * scope, active + eligible), `azure` (Management Group → Subscription →
 * Resource Group → Resource), `exchange` (Organization / management scope /
 * Administrative Unit), `sharepoint` (Tenant / site collection), `fabric`
 * (Workspace / Capacity / App), `defender` (Microsoft Defender XDR Unified
 * RBAC) and `billing` (Azure Billing account → profile / invoice section /
 * department / enrollment account / customer). The shape is plane-agnostic, so
 * a further plane is a new section plus a new resolver branch, nothing more.
 */

import type { Tier } from "@/lib/tiers";
import type {
  AppCredential,
  ActivitySourceDiagnostic,
} from "@/types/appRegistration";
import type { AppActivitySummary } from "@/types/enterpriseApp";

/** The service plane a role lives in. */
export type AccessPlane =
  | "entra"
  | "azure"
  | "exchange"
  | "sharepoint"
  | "fabric"
  | "defender"
  | "billing";

/**
 * One part of an analysis: a plane, or a section that is not a plane
 * (`ownership`, `membership`) but renders and fails just like one.
 *
 * Serves two consumers. Which sections are meaningful for a given principal
 * kind (`visibleSections` in lib/access/principal.ts), and which of them failed
 * (`AccessSectionErrors`) — `entra` appears in the first but never in the
 * second, because it is the only fatal plane: without it there is no result at
 * all, so it reports through the hook's `error` instead.
 */
export type AccessSection =
  | "entra"
  | "azure"
  | "exchange"
  | "sharepoint"
  | "fabric"
  | "defender"
  | "billing"
  | "ownership"
  | "membership"
  | "appPermissions"
  | "delegatedGrants"
  | "credentials"
  | "signInActivity";

/** Non-fatal note per section — absent means the section resolved cleanly. */
export type AccessSectionErrors = Partial<Record<AccessSection, string>>;

/**
 * What the PIM reads could tell us, beyond the rows themselves.
 *
 * The distinction is the whole point: PIM data being ABSENT means something
 * different in each case, and collapsing them is how an empty Eligible column
 * reads as "holds nothing standing-but-not-active" when it may mean "we could
 * not look".
 *
 *  - `ok`         — the reads succeeded; absence of eligible rows is a fact.
 *  - `unlicensed` — the tenant has no P2/Governance license, so PIM does not
 *                   exist here. Absence is the truth, and the two degradations
 *                   below are correct rather than misleading.
 *  - `unreadable` — PIM exists but the reads failed (consent, role, throttling).
 *                   Absence is NOT a fact and must not be presented as one.
 *
 * Two things degrade whenever the reads fail, either way: eligible assignments
 * are missing entirely, and the permanent-vs-activated split collapses, so a
 * role that is currently PIM-ACTIVATED (temporary) renders as `active-permanent`
 * (standing). The second is the dangerous one — it is wrong data, not absent
 * data — which is why `unreadable` has to reach the UI.
 */
export type PimReadStatus = "ok" | "unlicensed" | "unreadable";

/**
 * Where a role is scoped. Entra roles are Tenant- or AU-scoped; Azure roles are
 * scoped along the resource hierarchy; Exchange roles are scoped to the whole
 * organization, a recipient-filter management scope, or an Administrative Unit;
 * SharePoint rows are scoped either to the tenant (the admin roles) or to one
 * site collection; Fabric rows are scoped to a workspace, a capacity or a
 * published app. `other` is a defensive bucket for scope strings we don't
 * recognise (e.g. app-scoped directory roles) — shown with the raw id rather
 * than dropped.
 *
 * Fabric gets three levels rather than one because the badge is what
 * distinguishes a workspace role from capacity-admin rights — the two are
 * separate permission worlds on the same platform, and a single "Fabric"
 * badge would be constant within the table and therefore say nothing.
 *
 * The billing levels mirror the billing-account hierarchy, which differs per
 * agreement type: MCA has billing profiles and invoice sections, EA has
 * departments and enrollment accounts, MPA/CSP has customers — so where a user
 * is billed-scoped is exactly the fact the badge carries.
 */
export type AccessScopeLevel =
  | "tenant"
  | "administrativeUnit"
  | "managementGroup"
  | "subscription"
  | "resourceGroup"
  | "resource"
  | "exchangeOrganization"
  | "exchangeManagementScope"
  | "site"
  | "fabricWorkspace"
  | "fabricCapacity"
  | "fabricApp"
  | "fabricSemanticModel"
  | "billingAccount"
  | "billingProfile"
  | "invoiceSection"
  | "billingDepartment"
  | "enrollmentAccount"
  | "billingCustomer"
  | "other";

/**
 * How the user holds the role:
 * - `active-permanent`: currently effective, no expiry (standing assignment)
 * - `active-pim`: currently effective because a PIM role was activated (temporary)
 * - `eligible`: PIM-eligible but not currently active — the user CAN activate it
 */
export type AccessState = "active-permanent" | "active-pim" | "eligible";

/** Direct on the user, or inherited through a (possibly nested) group. */
export type AccessVia =
  | { kind: "direct" }
  | { kind: "group"; groupId: string; groupName: string };

/** One resolved role the user holds on one scope. */
export interface AccessAssignment {
  /** Stable React key — unique per (assignment, via-principal). */
  key: string;
  plane: AccessPlane;
  /** Role definition id (roleTemplateId for Entra; ARM roleDefinitionId for Azure). */
  roleId: string;
  /** Human-readable role name. */
  roleName: string;
  /**
   * One short line under the role name, for the cases where the name does not
   * say what the role grants. Populated only by Exchange application RBAC,
   * where "Application Exchange Full Access" silently includes calendars and
   * contacts — see APPLICATION_ROLE_PERMISSIONS. Omitted everywhere else, and
   * omitted for roles whose name already names their permission.
   */
  roleDetail?: string;
  scopeLevel: AccessScopeLevel;
  /** Raw scope id: "/" for tenant, the AU objectId, or the ARM scope string. */
  scopeId: string;
  /** Resolved human name for the scope (AU name, subscription name, …). */
  scopeName?: string;
  /**
   * Where the scope can be opened, when it has an address a browser
   * understands — SharePoint site collections and Fabric workspaces. A site or
   * workspace id is unreadable, so the name links out instead of being shown
   * next to a GUID (UX rule 1).
   */
  scopeUrl?: string;
  via: AccessVia;
  state: AccessState;
  /**
   * Tier of an Entra role: null = Unclassified. Other planes carry null. Azure rows
   * keep IDemFlow's three Azure levels instead, read from `roleId` at render and
   * export time (`azureRoleLevel`), never on this scale.
   */
  tier: Tier | null;
}

/**
 * Summary of the Exchange management roles a user only holds because a directory
 * role auto-maps them into a role group — collapsed out of the table so the
 * genuinely-explicit assignments stay readable (see lib/access/exchangeInheritance.ts).
 */
export interface ExchangeInheritedSummary {
  /** The role group the rows came through, e.g. "Organization Management". */
  roleGroup: string;
  /** The directory role(s) that granted it, e.g. ["Global Administrator"]. */
  directoryRoles: string[];
  /** How many management-role rows were collapsed. */
  roleCount: number;
}

/**
 * Lifecycle state of an owned object.
 *
 * Soft-deleted objects are deliberately NOT covered: the recycle bin has no
 * per-user navigation, so attributing one would mean reading the whole bin with
 * expanded owners on every analysis. Accepted gap — see backlog P3.
 */
export type OwnedObjectStatus = "enabled" | "disabled";

/** The directory object types this tool reports ownership for. */
export type OwnedObjectKind =
  | "appRegistration"
  | "servicePrincipal"
  | "group"
  | "device";

/**
 * A directory object the user OWNS.
 *
 * Deliberately not an AccessAssignment: ownership is not a role on a scope.
 * Forced into that shape, four of its five columns would be constants
 * ("Owner" / "Direct" / "Permanent" / no tier). Entra does not support groups
 * as owners, so there is no indirect path to model either — the user either
 * owns the object or does not.
 */
export interface OwnedObject {
  /** Stable React key. */
  key: string;
  kind: OwnedObjectKind;
  /** Directory object id — for apps and SPs this is NOT the appId. */
  objectId: string;
  displayName: string;
  /** Apps and SPs only: the client id, shared by a registration and its SP. */
  appId?: string;
  /**
   * Kind-specific one-line qualifier, pre-rendered so the table stays a plain
   * projection: the group flavour, or the device OS + join type. Apps and
   * service principals show `notes` instead.
   */
  detail?: string;
  /**
   * The object's own free-text "internal notes" field (applications and service
   * principals only). Often where an admin records what an app is for.
   */
  notes?: string;
  /**
   * Lifecycle state, unified across kinds so one column renders all of them:
   * app registrations from their own `Application.isDisabled`, service
   * principals and devices from `accountEnabled`. A registration and its
   * principal can be disabled independently, so each section reports its own
   * object's switch. Groups have no such state.
   */
  status?: OwnedObjectStatus;
  /**
   * Groups only. Owning a role-assignable group is an escalation path — the
   * owner can add themselves and inherit whatever directory role it holds —
   * so it gets its own flag rather than hiding inside `detail`.
   */
  isAssignableToRole?: boolean;
  /**
   * Apps and service principals: the tier of what the underlying principal may
   * DO — its directory roles and application permissions. Owning an app
   * registration means being able to add credentials and act as that principal,
   * so this, not the ownership itself, is the privilege that matters.
   * Null when nothing classified applies; undefined when the principal could not be
   * read, or one of its permissions' API could not be read and no T0 is known
   * (Unknown). Absent on groups and devices.
   */
  privilegeTier?: Tier | null;
  /** What produced `privilegeTier` — permission and role names. */
  privilegeReasons?: string[];
}

/**
 * A group the user is a DIRECT member of.
 *
 * Deliberately not an AccessAssignment, and — like OwnedObject — not tied to a
 * plane. The role planes surface a group only where its effect is queried; this
 * is the superset, every group the user is in, whether or not the tool
 * enumerates what it grants. No tier: group names are not consistent enough
 * across Security and Microsoft 365 groups to parse a tier reliably, so one
 * here would mislead more than inform.
 */
export interface GroupMembership {
  /** Stable React key. */
  key: string;
  /** Directory object id — used to deep-link to the group in the Entra portal. */
  id: string;
  displayName: string;
  /** Microsoft 365 / Security / Distribution — the group's own flavour. */
  category: "Security" | "Microsoft 365" | "Distribution";
  /**
   * A role-assignable group can carry a directory role, so its membership is a
   * privilege in its own right — flagged rather than left to the reader.
   */
  isAssignableToRole: boolean;
  /** Membership is rule-based (`DynamicMembership`) — cannot be removed by hand. */
  isDynamic: boolean;
  /** Synced from on-premises AD — not manageable in the cloud portal. */
  isOnPremSynced: boolean;
}

/**
 * One API permission a service principal holds on one resource application.
 *
 * Deliberately not an AccessAssignment, for the same reason OwnedObject is not:
 * forced into that shape, three of its five columns would be constants. `via`
 * is always direct — Microsoft does not put group-granted app roles in the
 * token, so an application permission cannot be inherited — `state` is always
 * permanent (app roles have no PIM), and `scopeLevel` is always tenant. It also
 * carries an axis AccessAssignment has no slot for: the RESOURCE application
 * the permission is on (Microsoft Graph, WindowsDefenderATP). Putting that in
 * `scopeName` would assert the resource app is a scope, which is false.
 *
 * Application and delegated permissions share this type because they are the
 * same fact — a permission on a resource — but they render in separate sections:
 * an application permission applies with no user present at all, a delegated one
 * only ever within a signed-in user's own rights. Conflating them in one table
 * would bury the single most important distinction about an application.
 */
export interface AppPermissionGrant {
  /** Stable React key. */
  key: string;
  permissionType: "application" | "delegated";
  /** The permission value, e.g. "Mail.Read". */
  permission: string;
  /** Object id of the resource service principal the permission is on. */
  resourceId: string;
  /** The resource's client id, when known. */
  resourceAppId?: string;
  resourceDisplayName: string;
  /**
   * Delegated only. `AllPrincipals` is a tenant-wide admin consent — it applies
   * to every user; `Principal` was consented per user.
   */
  consentType?: "AllPrincipals" | "Principal";
  /**
   * Delegated + `Principal` only: how many users consented it individually.
   * A count rather than a row per user — one client can hold hundreds of
   * per-user grants, and a list of bare object ids would answer nothing an
   * admin asks here (UX rule 1).
   */
  userCount?: number;
  /**
   * Application permissions only: the tier, on Microsoft Graph only (other APIs
   * are Unclassified, null); undefined when the permission's API could not be
   * read (Unknown).
   * Null on delegated rows by decision — the same permission name carries
   * different risk delegated than as an application permission, and one badge
   * for both would flatten that.
   */
  tier: Tier | null | undefined;
}

/** Full per-principal result, split by plane. */
export interface AccessResult {
  /**
   * The principal this result describes. Required, because which sections are
   * meaningful depends on the kind — a service principal has no SharePoint
   * rows and a user has no application permissions — and a consumer that only
   * sees the arrays cannot tell "empty because nothing found" from "empty
   * because this kind cannot have it".
   */
  principal: AccessPrincipal;
  /** Entra directory roles. */
  entra: AccessAssignment[];
  /** Azure RBAC assignments (management plane). */
  azure: AccessAssignment[];
  /**
   * Exchange Online management role assignments (management plane). Holds the
   * EXPLICITLY-assigned roles only: when the user is a Global/Exchange Admin,
   * the ~40 roles inherited via the "Organization Management" role group are
   * lifted out into `exchangeInherited` instead of flooding the table.
   */
  exchange: AccessAssignment[];
  /**
   * Present only when Organization Management rows were collapsed out of
   * `exchange` because the user holds a directory role that auto-maps into it
   * (Global/Exchange Admin). Summarised in a banner, not listed row-by-row.
   */
  exchangeInherited: ExchangeInheritedSummary | null;
  /**
   * SharePoint: the tenant-wide admin roles plus the group-connected sites the
   * user reaches through Microsoft 365 group membership or ownership. Directly
   * granted site permissions are NOT here — SharePoint has no way to query
   * them per user (see the resolver for the full ceiling).
   */
  sharepoint: AccessAssignment[];
  /**
   * Microsoft Fabric / Power BI: workspace roles, capacity admin rights and
   * published apps. Item-level permissions (Lakehouses, Notebooks, Reports,
   * Semantic Models) are NOT here — see the resolver for the ceiling.
   */
  fabric: AccessAssignment[];
  /**
   * Microsoft Defender XDR Unified RBAC role assignments — the portal-managed
   * roles (custom + built-in) assigned in security.microsoft.com, direct or via
   * a security group. Only the UNIFIED model is read: legacy per-workload
   * Defender RBAC (MDE device-group roles, MDI/MDCA scoped roles) and
   * Purview-governed experiences are not here, and a tenant that has not
   * activated Unified RBAC yields an empty list (see the resolver ceiling). The
   * privileged Entra Security roles that also grant Defender access appear in
   * `entra`, not here.
   */
  defender: AccessAssignment[];
  /**
   * Azure Billing RBAC role assignments — the billing account scope that sits
   * beside the management-group hierarchy, governed by the separate
   * `Microsoft.Billing/billingRoleAssignments` system. Rows span the billing
   * account and, per agreement type, its child scopes (MCA billing profiles /
   * invoice sections, EA departments / enrollment accounts, MPA customers).
   * Only scopes the signed-in admin can read appear, and MOSP accounts have no
   * billing-RBAC API (see the resolver ceiling).
   */
  billing: AccessAssignment[];
  /**
   * API permissions granted to this service principal, as app-role assignments.
   * These apply with NO signed-in user — an app-only token carrying Mail.Read
   * reads every mailbox in the tenant. Empty for users, who hold none.
   */
  appPermissions: AppPermissionGrant[];
  /**
   * Delegated permissions consented for this service principal. Only ever
   * exercised on behalf of a signed-in user, so the effective access is the
   * intersection with that user's own rights. Empty for users, and for managed
   * identities, which cannot run on-behalf-of flows at all.
   */
  delegatedGrants: AppPermissionGrant[];
  /**
   * Every credential that can authenticate AS this principal — client secrets,
   * certificates and federated identity credentials, from both the service
   * principal and its application object. Empty for users.
   */
  credentials: AppCredential[];
  /**
   * True when the application object behind the analyzed service principal
   * could not be read (normal for a multi-tenant app registered elsewhere), so
   * the UI can say that an empty credential list is not proof the principal
   * cannot authenticate.
   */
  applicationUnreadable: boolean;
  /**
   * What Privileged Identity Management could tell us about the Entra roles.
   *
   * `unlicensed` (no P2/Governance) and `unreadable` (PIM exists, the reads
   * failed) both produce the same empty PIM data, and the page must not let
   * either read as "this principal holds nothing eligible". See PimReadStatus
   * in lib/access/resolvers/entra.ts for what degrades in each case.
   */
  pimStatus: PimReadStatus;
  /**
   * When this principal last actually authenticated, or null when nothing is
   * known. Null is NOT proof of disuse — see `activityDiagnostics` for why a
   * read may have returned nothing.
   */
  signInActivity: AppActivitySummary | null;
  /**
   * Why the activity read succeeded or failed, in the same shape the App
   * Registrations page renders. A blank activity cell must never be presented
   * as "unused" when the read was simply refused.
   */
  activityDiagnostics: ActivitySourceDiagnostic[];
  /** Directory objects the user owns: apps, service principals, groups, devices. */
  ownership: OwnedObject[];
  /**
   * Groups the user is a DIRECT member of. The superset behind the "via group"
   * role rows: where a group actually grants access outside the queried planes
   * (SSO, licensing, Conditional Access, on-premises, access packages) is not
   * resolved here — the membership itself is the signal.
   */
  groupMemberships: GroupMembership[];
}

/**
 * What kind of identity is being analyzed.
 *
 * Managed identities are service principals underneath — every SP-shaped read
 * applies to them — but they are called out separately because the questions
 * that matter differ: which Azure resource carries this identity, and which
 * workload can federate into it. `servicePrincipalType` keeps the raw Entra
 * value (Application / ManagedIdentity / ServiceIdentity / Legacy) for the
 * cases where the three-way split is too coarse.
 */
export type PrincipalKind = "user" | "servicePrincipal" | "managedIdentity";

/**
 * A principal pickable in the Access Analyzer combobox, and echoed back on the
 * result so every consumer can tell what was analyzed.
 *
 * `userPrincipalName` is optional because service principals have none, and
 * `appId` because users have none — the pair is what disambiguates two
 * applications that share a display name (UX rule 1).
 */
export interface AccessPrincipal {
  id: string;
  displayName: string;
  kind: PrincipalKind;
  /** Users only. */
  userPrincipalName?: string;
  /** Service principals and managed identities only — the client id. */
  appId?: string;
  /** Raw Entra value, kept for the distinctions `kind` flattens away. */
  servicePrincipalType?: string;
}
