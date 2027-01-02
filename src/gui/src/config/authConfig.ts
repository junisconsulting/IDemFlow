import type { Configuration } from "@azure/msal-browser";
import { getAuthConfig } from "@/config/runtimeConfig";
import { CLOUDS, authorityFor, type CloudId } from "@/config/clouds";

/**
 * Build an MSAL configuration for a SPECIFIC tenant in a SPECIFIC cloud.
 *
 * Multi-tenant IDemFlow gives every connected tenant its own app
 * registration (its own clientId) in its own sovereign cloud, so every
 * tenant gets its own PublicClientApplication instance — see
 * TenantContext for the instance registry.
 *
 * `knownAuthorities` is set ONLY for sovereign clouds (Azure China)
 * whose authority host is not the public login.microsoftonline.com. For
 * Azure Global it is intentionally omitted: MSAL already trusts the
 * public cloud, and omitting it keeps the home-tenant config byte-for-
 * byte identical to the pre-multi-tenant build.
 */
export function buildTenantMsalConfig(params: {
  clientId: string;
  tenantId: string;
  cloud: CloudId;
}): Configuration {
  const { clientId, tenantId, cloud } = params;
  return {
    auth: {
      clientId,
      authority: authorityFor(cloud, tenantId),
      redirectUri: window.location.origin,
      ...(cloud === "global"
        ? {}
        : { knownAuthorities: [CLOUDS[cloud].authorityDomain] }),
    },
    cache: {
      // sessionStorage, never localStorage, for admin tools (src/gui/CLAUDE.md)
      cacheLocation: "sessionStorage",
      storeAuthStateInCookie: false,
    },
  };
}

/**
 * Build the MSAL configuration for the HOME tenant — the tenant IDemFlow
 * was installed against. Consumed by main.tsx for the root MsalProvider
 * instance. The home tenant is always in Azure Global today.
 *
 * `selfService` picks the IDemFlow Self-Service registration and its own
 * redirect URI (`{origin}/me`, registered on that app only), so a sign-in
 * response lands on a path that bootstraps the client that started it.
 * Without it: the IDemFlow admin registration, redirect URI `{origin}`.
 *
 * Must be called AFTER fetchAuthConfig() resolves (i.e. in main.tsx
 * after config is loaded). Reads the config resolved by fetchAuthConfig()
 * (see runtimeConfig.ts).
 */
export function buildMsalConfig(selfService = false): Configuration {
  const { clientId, tenantId, selfServiceClientId } = getAuthConfig();
  const config = buildTenantMsalConfig({
    clientId: selfService ? selfServiceClientId : clientId,
    tenantId,
    cloud: "global",
  });
  return selfService
    ? { ...config, auth: { ...config.auth, redirectUri: window.location.origin + SELF_SERVICE_PATH } }
    : config;
}

/** The self-service shell's path and its MSAL client's redirect URI path. */
export const SELF_SERVICE_PATH = "/me";

/**
 * Whether a page load belongs to the self-service shell: `/me` and `/me/…`,
 * in any case (react-router matches case-insensitively too). Every other
 * path is the admin shell. The shell, and with it the MSAL client, is
 * chosen once per page load from this test (main.tsx).
 */
export function isSelfServicePath(pathname: string): boolean {
  return /^\/me(\/|$)/i.test(pathname);
}

/** MSAL's one interaction flag per tab; its value is the client id that set it. */
const INTERACTION_STATUS_KEY = "msal.interaction.status";

/**
 * Drop the OTHER client's interaction flag before this page load creates its
 * MSAL instance. Both clients share the entry; after a sign-in that ended on
 * Entra's own error page it still names the client that started it, and the
 * other client in the same tab then answers `interaction_in_progress` (live
 * check 2026-10-20). A flag of this client's own is left to MSAL.
 */
export function clearOtherClientInteraction(
  storage: Pick<Storage, "getItem" | "removeItem">,
  otherClientId: string,
): void {
  if (storage.getItem(INTERACTION_STATUS_KEY) === otherClientId) {
    storage.removeItem(INTERACTION_STATUS_KEY);
  }
}

// Scopes per feature -- principle of least privilege
export const ADMIN_ACCOUNT_READ_SCOPES = ["User.Read.All"];
export const ADMIN_ACCOUNT_WRITE_SCOPES = ["User.ReadWrite.All"];

// The tenant's verified domains (account domains of new admin accounts and
// cloud-only users): /organization.verifiedDomains is readable with the base User.Read
// sign-in scope — no extra consent required.
export const ORG_READ_SCOPES = ["User.Read"];

// Cloud-only users page: sign-in activity requires AuditLog.Read.All
export const CLOUD_USERS_READ_SCOPES = ["User.Read.All", "AuditLog.Read.All"];

// Admin accounts' sign-in methods (start page passkey row, Admin accounts tab; ADR 0028):
// read per account, plus Global Reader, Privileged Authentication Administrator or
// Global Administrator for the signed-in user
export const SIGN_IN_METHODS_READ_SCOPES = ["UserAuthenticationMethod.Read.All"];

// Guest invitation: requires User.Invite.All
export const GUEST_INVITE_SCOPES = ["User.Invite.All"];

// Delegated Mail.Send — used for quick template test sends via /me/sendMail.
// This lets the admin send a preview to their own mailbox without having to
// configure Managed Identity + Exchange Online RBAC first. Mail.Send is a
// user-consent permission, so the admin will be prompted once.
export const MAIL_SEND_SCOPES = ["Mail.Send"];

// Lifecycle notifications: resolve a hand-typed recipient address to its
// directory display name so the mail greets a person instead of a role
// label. User.Read.All rather than the leaner User.ReadBasic.All — the
// Users page already holds it, so no consent prompt appears mid-send.
export const RECIPIENT_LOOKUP_SCOPES = ["User.Read.All"];

// Access Reviews: read and create access review schedule definitions
export const ACCESS_REVIEW_SCOPES = ["AccessReview.ReadWrite.All"];

// Tenant license info: read subscribedSkus to verify feature prerequisites
export const LICENSE_READ_SCOPES = ["Directory.Read.All"];

// Conditional Access: read CA policies for audit and compliance checks
export const CA_READ_SCOPES = ["Policy.Read.All"];

// App consent policies, for the custom roles that can grant tenant-wide
// consent under them (ADR 0025). Policy.Read.All does not cover this read.
export const CONSENT_POLICY_READ_SCOPES = ["Policy.Read.PermissionGrant"];

// Batch id → display-name lookup via POST /directoryObjects/getByIds.
// Directory.Read.All covers every object kind the call can return, so
// one scope resolves users, groups and service principals alike.
export const DIRECTORY_OBJECT_LOOKUP_SCOPES = ["Directory.Read.All"];

// CA governance baseline checks. Union of everything the aggregate
// evaluator touches so MSAL consents once rather than prompting again
// mid-verify: the policies themselves, plus the declared break-glass
// accounts and their transitive group memberships (an account excluded
// through grp-ca-exclude-breakglass is excluded just as validly as one
// named directly, so the groups have to be resolved).
//
// Directory.Read.All rather than User.Read.All for the account reads.
// Both cover `/users/{id}` and `transitiveMemberOf`, both are already
// consented elsewhere in the product, so neither widens what the app
// asks of a tenant — but only Directory.Read.All is in
// INTEGRATION_SCOPES, and the integration suite skips any category
// whose scopes it does not hold. With User.Read.All the whole
// Conditional Access category was silently skipped, so the checks were
// never exercised against live Graph.
export const CA_GOVERNANCE_READ_SCOPES = [
  "Policy.Read.All",
  "Directory.Read.All",
];

// PIM: read eligible/active role assignments and role management policies
export const PIM_READ_SCOPES = [
  "RoleEligibilitySchedule.Read.Directory",
  "RoleAssignmentSchedule.Read.Directory",
  "RoleManagement.Read.Directory",
];

// Groups: read security groups with naming convention, member counts, role-assignable status
/** PIM for Groups: read eligibility schedules (who is eligible for
 *  membership/ownership of a group). Separate resource namespace from the
 *  directory-role PIM scopes above — those do NOT cover group PIM. */
export const PIM_GROUP_READ_SCOPES = [
  "PrivilegedEligibilitySchedule.Read.AzureADGroup",
];

export const GROUP_READ_SCOPES = ["Group.Read.All"];

// Groups: create and delete managed security groups
export const GROUP_WRITE_SCOPES = ["Group.ReadWrite.All"];

// Temporary Access Pass: issue a TAP on a newly created admin account so the
// owner can complete first sign-in + security-info registration. Setting a
// TAP on an admin-tier target requires the operator to hold Privileged
// Authentication Administrator (Authentication Administrator is not enough).
export const TAP_WRITE_SCOPES = ["UserAuthenticationMethod.ReadWrite.All"];

// Temporary Access Pass policy: read the tenant's TAP authentication method
// policy (min/max lifetime) so Settings → Governance → Admin Onboarding can
// bound the configurable onboarding-TAP lifetime to what the tenant allows.
export const TAP_POLICY_READ_SCOPES = ["Policy.Read.AuthenticationMethod"];

// App registrations: Application.Read.All for SPs/apps, Directory.Read.All for oauth2PermissionGrants
export const APP_READ_SCOPES = ["Application.Read.All", "Directory.Read.All"];

// Permission Check: who holds an API permission or a directory role. App role
// assignments, delegated grants, owners, group members, getByIds and role
// assignments/definitions — every scope here is already consented for other
// pages, so the page asks a tenant for nothing new. Its PIM reads use
// PIM_READ_SCOPES and PIM_GROUP_READ_SCOPES.
export const PERMISSION_CHECK_READ_SCOPES = [
  "Application.Read.All",
  "Directory.Read.All",
  "RoleManagement.Read.Directory",
];

// App registrations: write scope for disable/enable operations, for editing an
// application's declared API permissions (requiredResourceAccess), and for
// creating the enterprise application a grant needs to hang off.
export const APP_WRITE_SCOPES = ["Application.ReadWrite.All"];

// The IDemFlow Self-Service registration's whole permission set: sign-in, and the
// owner page reading and deactivating the user's own apps. Every user and guest
// gets a token with these, so a scope joins only with a self-service feature that
// needs it. Pinned against the setup script by setup-script-scopes.test.ts.
export const SELF_SERVICE_SCOPES = ["User.Read", ...APP_WRITE_SCOPES];

// The self-service shell's sign-in scope (LoginButton): the base scope of the
// set above. The admin shell's User.Read.All is not in it and would fail.
export const SELF_SERVICE_SIGN_IN_SCOPES = ["User.Read"];

// API permission management: create and delete appRoleAssignments — this is
// both "assign an application permission to a service principal" and "grant
// admin consent for an application permission", which are the same object.
//
// DELIBERATELY SEPARATE from the delegated scope below rather than one bundle:
// the service-principal surface only ever writes app roles, so bundling would
// make it ask for a consent scope it never uses. Same reasoning the
// Configuration-Management note further down gives for per-resource scopes.
//
// POSTURE NOTE: AppRoleAssignment.ReadWrite.All can grant itself any app role,
// including RoleManagement.ReadWrite.Directory — a path to Global Administrator
// of its own, T0 by ADR 0012's definition. Application.ReadWrite.All above
// opens the same class of path, so this widens an existing T0 surface rather
// than creating a new one. It is
// still a deliberate posture decision, and MSAL only requests it on first use.
export const APP_ROLE_ASSIGNMENT_WRITE_SCOPES = ["AppRoleAssignment.ReadWrite.All"];

// API permission management: create, update and delete oauth2PermissionGrants
// — tenant-wide admin consent for DELEGATED permissions. Only the app
// registration surface writes these.
export const DELEGATED_GRANT_WRITE_SCOPES = ["DelegatedPermissionGrant.ReadWrite.All"];

// App registration sign-in activity report (aggregated): requires Reports.Read.All
export const APP_ACTIVITY_REPORT_SCOPES = ["Reports.Read.All"];

// SCIM / application provisioning: read the synchronization jobs configured on
// service principals, plus the service principal list and its app-role
// assignments (Application.Read.All covers both, so Directory.Read.All is not
// needed here).
//
// Beyond the consent the SIGNED-IN ACCOUNT must hold Application
// Administrator, Cloud Application Administrator or Hybrid Identity
// Administrator — Microsoft documents no read-only-without-a-role path. Both
// causes answer 403, so the SCIM hook branches on the error CODE
// (isRoleRestrictionError before isPermissionError).
export const SCIM_READ_SCOPES = ["Synchronization.Read.All", "Application.Read.All"];

// Application Proxy: the service principals carrying the App Proxy tag plus
// the onPremisesPublishing block on their application objects (beta). Both
// reads are covered by Application.Read.All. Deliberately NOT
// Directory.ReadWrite.All: that is what the connectorGroup navigation needs
// (Microsoft documents no read-only alternative), and a read-only page must
// not carry a write scope — so the connector group is not shown.
export const APP_PROXY_READ_SCOPES = ["Application.Read.All"];

// Devices: read device objects and registered owners
export const DEVICE_READ_SCOPES = ["Device.Read.All"];

// Devices: disable/enable/delete device objects
export const DEVICE_WRITE_SCOPES = ["Device.ReadWrite.All"];

// Directory roles and memberships: role assignments, transitive memberships,
// the names of administrative units a role is scoped to (Directory.Read.All
// covers GET /directory/administrativeUnits/{id} per Microsoft's reference).
export const DIRECTORY_ROLE_READ_SCOPES = ["Directory.Read.All", "RoleManagement.Read.Directory"];

// SharePoint — resolve the site connected to a Microsoft 365 group, for the
// Access Analyzer's SharePoint plane. Unlike the Azure and Exchange
// planes this IS a Microsoft Graph scope, so it needs no separate token
// audience and no second consent flow. Sites.Read.All is what Microsoft
// documents as least-privileged for GET /groups/{id}/sites/root.
export const SHAREPOINT_READ_SCOPES = ["Sites.Read.All"];

// Azure Resource Manager (ARM) — read Azure RBAC role assignments via the
// Azure Resource Graph. This is NOT a Microsoft Graph scope: its audience is
// the Azure Service Management API (management.azure.com), a separate resource
// that needs its own delegated permission + admin consent on the app
// registration. Used by the Access Analyzer's Azure plane and T0 Protection.
export const AZURE_ARM_SCOPES = ["https://management.azure.com/user_impersonation"];

// Exchange Online Admin API — read Exchange RBAC (management role assignments)
// for the Access Analyzer's Exchange plane. NOT a Microsoft Graph scope:
// the audience is Office 365 Exchange Online (outlook.office365.com), a third
// resource needing its own delegated permission + admin consent. Microsoft
// documents `/.default` as the scope to request for this resource, so the token
// carries whatever is consented — no per-scope request here. Because that
// endpoint sends no CORS headers, calls are relayed through the backend proxy
// at /api/exo/invoke.
//
// The required permission is `Exchange.Manage`, NOT `Exchange.ManageV2`. The two
// are not interchangeable: ManageV2 authorizes only the supported adminapi/v2.0
// endpoints (which expose no Exchange RBAC), while the adminapi/beta endpoint we
// call authorizes on Exchange.Manage. With only ManageV2 consented Exchange
// answers 403 from the mailbox backend — a valid token whose scope does not
// cover this endpoint.
export const EXCHANGE_ADMIN_SCOPES = ["https://outlook.office365.com/.default"];

// Microsoft Fabric / Power BI admin API — read the workspaces, capacities and
// apps a user can reach, for the Access Analyzer's Fabric plane. NOT a
// Microsoft Graph scope: the audience is the Power BI Service
// (analysis.windows.net/powerbi/api), a fourth resource needing its own
// delegated permission + admin consent on the app registration.
//
// Read-only on purpose: Tenant.Read.All, never Tenant.ReadWrite.All. Beyond the
// consent, the SIGNED-IN ACCOUNT must hold the Fabric Administrator directory
// role — Microsoft exposes no read-only alternative for these admin endpoints,
// so a Reader-style role is not enough (unlike every other plane).
export const FABRIC_ADMIN_SCOPES = [
  "https://analysis.windows.net/powerbi/api/Tenant.Read.All",
];

// Microsoft Defender XDR Unified RBAC — read the portal-managed role
// assignments a user holds, for the Access Analyzer's Defender plane.
// This IS a Microsoft Graph scope (no separate audience, unlike Exchange /
// Fabric / Azure), but the endpoint is Graph BETA
// (/beta/roleManagement/defender/roleAssignments) and, like Fabric, the
// signed-in account most likely needs a Security-tier directory role — reading
// Permissions & roles in the Defender portal requires at least Security
// Administrator, and the Graph read is expected to enforce similarly.
export const DEFENDER_READ_SCOPES = ["RoleManagement.Read.Defender"];

// Exchange Online APPLICATION RBAC — the role assignments Exchange grants to a
// SERVICE PRINCIPAL, read from Microsoft Graph beta
// (/beta/roleManagement/exchange/roleAssignments). Same shape as
// DEFENDER_READ_SCOPES above: Graph beta plus one RoleManagement.Read.* scope,
// no new token audience.
//
// NOT interchangeable with EXCHANGE_ADMIN_SCOPES above. That one targets the
// Exchange admin API on the outlook.office365.com audience and drives the USER
// Exchange plane; this is a plain Graph scope on a documented endpoint. The two
// coexist on purpose — two permission systems, two codepaths, one section per
// principal kind.
//
// The provider used to reject an unfiltered LIST (a $filter on principalId,
// roleDefinitionId or appScopeId was mandatory); since 2026-09-21 it answers
// 200, pinned by the tripwire in access-analyzer.int.test.ts. Principals are
// identified by path (/ServicePrincipals/{objectId}), never by bare object id.
export const EXCHANGE_APP_RBAC_SCOPES = ["RoleManagement.Read.Exchange"];

// Configuration Management read/write scopes are intentionally NOT
// declared as a single bundle — each baseline resource carries its own
// minimal `readScopes` / `writeScopes` (see types/baselines.ts). This
// keeps consent prompts surgical: an admin who never opens the
// Authentication Methods category never sees `Policy.Read.AuthenticationMethod`.

/**
 * All delegated API permission scopes used by this application.
 * Shown in the Settings page so the admin can verify what the app requests.
 */
export const ALL_PERMISSION_SCOPES = [
  { scope: "User.Read.All", description: "Read all user profiles", usedBy: "Users, Admin Accounts, Dashboard" },
  { scope: "User.ReadWrite.All", description: "Read and write all user profiles", usedBy: "Admin account management" },
  { scope: "User.Invite.All", description: "Invite guest users", usedBy: "Guest management" },
  { scope: "AuditLog.Read.All", description: "Read audit and sign-in logs", usedBy: "Users, sign-in activity; disabled-since tooltip on Users, Devices, App Registrations, Enterprise Apps" },
  { scope: "Application.Read.All", description: "Read all app registrations", usedBy: "App Registrations, App Proxy, Permission Check, T0 Protection" },
  { scope: "Application.ReadWrite.All", description: "Manage app registrations", usedBy: "App disable/enable, API permission management (declare permissions, create the enterprise application)" },
  { scope: "AppRoleAssignment.ReadWrite.All", description: "Assign and remove application permissions (app roles) on service principals — this is also what grants admin consent for them. A path to Global Administrator of its own: it can grant any app role, including role management", usedBy: "API permission management — application permissions" },
  { scope: "DelegatedPermissionGrant.ReadWrite.All", description: "Grant and revoke tenant-wide admin consent for delegated permissions", usedBy: "API permission management — delegated permissions" },
  { scope: "Synchronization.Read.All", description: "Read application provisioning (SCIM) jobs and their status. The signed-in account must additionally hold Application Administrator, Cloud Application Administrator or Hybrid Identity Administrator", usedBy: "SCIM page" },
  { scope: "Device.Read.All", description: "Read all device objects and registered owners", usedBy: "Devices page" },
  { scope: "Device.ReadWrite.All", description: "Disable, enable, and delete device objects", usedBy: "Device lifecycle management" },
  { scope: "Directory.Read.All", description: "Read directory data", usedBy: "Apps, Licenses, Permission Check, T0 Protection, Baselines — Verify (licence and group settings)" },
  { scope: "Reports.Read.All", description: "Read activity reports", usedBy: "App sign-in activity" },
  { scope: "AccessReview.ReadWrite.All", description: "Manage access reviews", usedBy: "Entra Governance" },
  { scope: "Mail.Send", description: "Send mail as the signed-in user", usedBy: "Template test send" },
  { scope: "Policy.Read.All", description: "Read Conditional Access policies", usedBy: "CA Audit, T0 Protection" },
  { scope: "Policy.Read.PermissionGrant", description: "Read app consent policies", usedBy: "T0 Protection, Role Assignments, Role Classification — custom roles that can grant tenant-wide consent" },
  { scope: "RoleEligibilitySchedule.Read.Directory", description: "Read PIM eligible assignments", usedBy: "PIM Overview, Permission Check, T0 Protection" },
  { scope: "PrivilegedEligibilitySchedule.Read.AzureADGroup", description: "Read PIM for Groups eligibility schedules (who is eligible for group membership or ownership)", usedBy: "Groups — Where used, Permission Check, T0 Protection" },
  { scope: "RoleAssignmentSchedule.Read.Directory", description: "Read PIM active assignments", usedBy: "PIM Overview, T0 Protection" },
  { scope: "Group.Read.All", description: "Read all groups", usedBy: "Groups management, T0 Protection" },
  { scope: "Group.ReadWrite.All", description: "Create and manage groups", usedBy: "Group creation, owner & description edits, admin account onboarding (group membership)" },
  { scope: "UserAuthenticationMethod.Read.All", description: "Read the sign-in methods of admin accounts (method types and passkey details). The signed-in account must additionally hold Global Reader, Privileged Authentication Administrator or Global Administrator", usedBy: "Dashboard — admin accounts without a passkey; Users — Admin accounts tab, Sign-in methods" },
  { scope: "UserAuthenticationMethod.ReadWrite.All", description: "Issue Temporary Access Passes for users", usedBy: "Admin account onboarding (TAP)" },
  { scope: "RoleManagement.Read.Directory", description: "Read role management data", usedBy: "Tiering / role assignments, Role Classification (custom roles), Permission Check, T0 Protection" },
  { scope: "RoleManagement.ReadWrite.Directory", description: "Manage role assignments", usedBy: "Groups — owner, description and delete changes on role-assignable groups (Group.ReadWrite.All alone is refused for them)" },
  { scope: "Policy.ReadWrite.Authorization", description: "Update tenant authorization policy", usedBy: "Baselines — Apply" },
  { scope: "Policy.Read.AuthenticationMethod", description: "Read authentication method policies", usedBy: "Baselines — Verify (Authentication Methods), Settings — Admin Onboarding (TAP policy range)" },
  { scope: "Policy.ReadWrite.AuthenticationMethod", description: "Update authentication method policies", usedBy: "Baselines — Apply (Authentication Methods)" },
  { scope: "Policy.ReadWrite.CrossTenantAccess", description: "Update cross-tenant access policy", usedBy: "Baselines — Apply (External Collaboration)" },
  { scope: "Sites.Read.All", description: "Read SharePoint sites, to resolve the site connected to a Microsoft 365 group", usedBy: "Access Analyzer — SharePoint plane" },
  { scope: "https://management.azure.com/user_impersonation", description: "Read Azure RBAC role assignments (Azure Service Management — separate from Microsoft Graph, needs its own admin consent)", usedBy: "Access Analyzer — Azure plane; T0 Protection — groups with Azure rights that control access or take over an identity" },
  { scope: "Exchange.Manage", description: "Read Exchange Online management role assignments (Office 365 Exchange Online — separate from Microsoft Graph, needs its own admin consent). Exchange.ManageV2 does NOT substitute for this one", usedBy: "Access Analyzer — Exchange plane (users), and naming the mailbox an application's management scope targets" },
  { scope: "https://analysis.windows.net/powerbi/api/Tenant.Read.All", description: "Read Fabric / Power BI workspace roles, capacity admins and apps (Power BI Service — separate from Microsoft Graph, needs its own admin consent). The signed-in account must additionally hold the Fabric Administrator role", usedBy: "Access Analyzer — Fabric plane" },
  { scope: "RoleManagement.Read.Defender", description: "Read Microsoft Defender XDR Unified RBAC role assignments (Microsoft Graph beta). The signed-in account most likely also needs a Security-tier directory role", usedBy: "Access Analyzer — Defender plane" },
  { scope: "RoleManagement.Read.Exchange", description: "Read Exchange Online application RBAC role assignments granted to service principals (Microsoft Graph beta). Separate from the Exchange admin API permission above — the signed-in account also needs an Exchange role that can view RBAC", usedBy: "Access Analyzer — Exchange application RBAC (applications)" },
] as const;
