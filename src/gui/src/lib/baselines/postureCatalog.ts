/**
 * Posture catalog — the data layer that drives Configuration Management.
 *
 * Categories group together mutually-exclusive postures (admin picks ONE
 * posture per category as the active baseline). Each posture ships a
 * complete `desired` payload in MS Graph schema (camelCase, nested) that
 * the verify and apply layers consume directly — no schema translation.
 *
 * Design notes:
 *   - Property values are validated against Microsoft Learn / TrustedSec
 *     recommendations.
 *   - Postures only declare the properties we want to actively monitor.
 *     Properties absent from `desired` are NOT watched, so admins can
 *     layer their own customisations without the verify treating them
 *     as drift.
 *   - The posture style (`restrictive` / `balanced` / `permissive`)
 *     gives admins a quick comparative read before they pick.
 */

import type { BaselineCategory, BaselineResource } from "@/types/baselines";
import { CA_GOVERNANCE_READ_SCOPES } from "@/config/authConfig";
// Well-known `guestUserRoleId` role-template GUIDs. Defined centrally in
// knownPropertyValues.ts (which also carries their admin-facing labels,
// used by the drift diff viewer) so there is one source of truth.
import { GUEST_USER_ROLE_RESTRICTED as GUEST_USER_ROLE_RESTRICTED_GUEST } from "@/lib/baselines/knownPropertyValues";

/** Built-in `authenticationStrengthPolicy` ids — stable across all tenants */
const PHISHING_RESISTANT_MFA_STRENGTH_ID =
  "00000000-0000-0000-0000-000000000004";

// ── Category 1 — Tenant Authorization Policy ───────────────────

/**
 * Authorization policy resource is shared between postures — only the
 * `desired` body changes per posture. Centralising the endpoint /
 * scopes prevents accidental drift between posture definitions.
 *
 * `portalUrl` points at the User Settings blade. Microsoft surfaces
 * `allowedToCreateApps`, `allowedToCreateTenants`, and
 * `allowedToCreateSecurityGroups` there. The remaining flags
 * (`blockMsolPowerShell`, `allowInvitesFrom`, `guestUserRoleId`,
 * `allowEmailVerifiedUsersToJoinOrganization`) live on adjacent blades
 * — admins navigate from User Settings without leaving the section.
 */
const AUTHZ_POLICY_BASE = {
  displayName: "Tenant Authorization Policy",
  graphEndpoint: "/policies/authorizationPolicy",
  readScopes: ["Policy.Read.All"],
  writeScopes: ["Policy.ReadWrite.Authorization"],
  resourceType: "microsoft.entra.authorizationPolicy",
  portalUrl:
    "https://entra.microsoft.com/#view/Microsoft_AAD_UsersAndTenants/UserManagementMenuBlade/~/UserSettings",
};

const TENANT_AUTHZ_CATEGORY: BaselineCategory = {
  id: "tenant-authz",
  displayName: "Tenant Authorization",
  summary:
    "Tenant-wide flags governing default user permissions, guest invitations, and the legacy MSOL PowerShell back-door.",
  tier: "T0",
  icon: "Shield",
  defaultPostureId: "hardened",
  postures: [
    {
      id: "hardened",
      displayName: "Hardened",
      style: "restrictive",
      summary:
        "Blocks user app/tenant/group creation, disables MSOL PowerShell, restricts guest invites and directory reads.",
      rationale: [
        "Blocks the four most-abused tenant-wide back-doors:",
        "• allowedToCreateApps = false — closes the consent-grant attack vector.",
        "• allowedToCreateTenants = false — prevents tenant sprawl from internal users.",
        "• allowedToCreateSecurityGroups = false — keeps group creation in admin hands so the naming convention can be enforced.",
        "• blockMsolPowerShell = true — disables the deprecated MSOL PowerShell module which has weaker auditing.",
        "Plus: allowInvitesFrom = adminsAndGuestInviters and guestUserRoleId = RestrictedGuest — limits external-collaboration surface and what guests can read.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Default user permissions",
          url: "https://learn.microsoft.com/en-us/entra/identity/users/users-default-permissions",
        },
        {
          label: "Microsoft Learn — Restrict guest access",
          url: "https://learn.microsoft.com/en-us/entra/identity/users/users-restrict-guest-permissions",
        },
      ],
      resources: [
        {
          ...AUTHZ_POLICY_BASE,
          desired: {
            blockMsolPowerShell: true,
            allowInvitesFrom: "adminsAndGuestInviters",
            guestUserRoleId: GUEST_USER_ROLE_RESTRICTED_GUEST,
            allowEmailVerifiedUsersToJoinOrganization: false,
            defaultUserRolePermissions: {
              allowedToCreateApps: false,
              allowedToCreateTenants: false,
              allowedToCreateSecurityGroups: false,
            },
          },
        },
      ],
    },
    {
      id: "balanced",
      displayName: "Balanced",
      style: "balanced",
      summary:
        "Same hardening as Hardened, but lets users create security groups for self-service team setup.",
      rationale: [
        "Like Hardened with one relaxation:",
        "• allowedToCreateSecurityGroups = true — users can create personal collaboration groups without raising a ticket. Naming-convention enforcement happens via the Groups module's create flow instead of by blanket prohibition.",
        "All other guardrails (apps, tenants, MSOL PowerShell, guest restrictions) remain hardened.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Default user permissions",
          url: "https://learn.microsoft.com/en-us/entra/identity/users/users-default-permissions",
        },
      ],
      resources: [
        {
          ...AUTHZ_POLICY_BASE,
          desired: {
            blockMsolPowerShell: true,
            allowInvitesFrom: "adminsAndGuestInviters",
            guestUserRoleId: GUEST_USER_ROLE_RESTRICTED_GUEST,
            allowEmailVerifiedUsersToJoinOrganization: false,
            defaultUserRolePermissions: {
              allowedToCreateApps: false,
              allowedToCreateTenants: false,
              allowedToCreateSecurityGroups: true,
            },
          },
        },
      ],
    },
  ],
};

// ── Category 2 — Authentication Methods ────────────────────────

/**
 * Endpoints + scopes for each method config — referenced by all
 * auth-methods postures. Each method has its own configuration page in
 * the Authentication methods policy blade; we deep-link via the
 * `methodId` query string which the Entra portal honours stably.
 */
const AUTH_METHODS_PORTAL =
  "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/AuthenticationMethodsMenuBlade/~/AdminAuthMethods";

const FIDO2 = {
  displayName: "FIDO2",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Fido2",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicyFido2",
  portalUrl: AUTH_METHODS_PORTAL,
  // Required by Microsoft Graph on PATCH — the parent
  // authenticationMethodConfigurations collection is polymorphic, so
  // Graph rejects updates without the concrete type discriminator.
  odataType: "#microsoft.graph.fido2AuthenticationMethodConfiguration",
};
const AUTHENTICATOR = {
  displayName: "Microsoft Authenticator",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/MicrosoftAuthenticator",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicyAuthenticator",
  portalUrl: AUTH_METHODS_PORTAL,
  odataType:
    "#microsoft.graph.microsoftAuthenticatorAuthenticationMethodConfiguration",
};
const TAP = {
  displayName: "Temporary Access Pass",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/TemporaryAccessPass",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicyTemporary",
  portalUrl: AUTH_METHODS_PORTAL,
  odataType:
    "#microsoft.graph.temporaryAccessPassAuthenticationMethodConfiguration",
};
const SMS = {
  displayName: "SMS",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Sms",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicySms",
  portalUrl: AUTH_METHODS_PORTAL,
  odataType: "#microsoft.graph.smsAuthenticationMethodConfiguration",
};
const VOICE = {
  displayName: "Voice",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Voice",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicyVoice",
  portalUrl: AUTH_METHODS_PORTAL,
  odataType: "#microsoft.graph.voiceAuthenticationMethodConfiguration",
};
const EMAIL = {
  displayName: "Email OTP",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Email",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicyEmail",
  portalUrl: AUTH_METHODS_PORTAL,
  odataType: "#microsoft.graph.emailAuthenticationMethodConfiguration",
};

const AUTH_METHODS_CATEGORY: BaselineCategory = {
  id: "auth-methods",
  displayName: "Authentication Methods",
  summary:
    "Tenant-wide auth method policies — FIDO2, Authenticator, TAP, and the legacy SMS / Voice / Email OTP paths.",
  tier: "T0",
  icon: "Fingerprint",
  defaultPostureId: "phishing-resistant",
  postures: [
    {
      id: "phishing-resistant",
      displayName: "Phishing-resistant",
      style: "restrictive",
      summary:
        "FIDO2 attestation enforced, TAP multi-use capped at 1–8h, SMS / Voice / Email OTP disabled tenant-wide.",
      rationale: [
        "The strongest posture available without bespoke per-method scope work:",
        "• FIDO2: state=enabled, isAttestationEnforced=true, self-service registration allowed.",
        "• TAP: lifetime hard-capped at 60–480 min (8h). One-time use is not enforced at policy level (isUsableOnce=false) so manually issued helpdesk TAPs may still be multi-use; IDemFlow's admin-onboarding TAPs are always created single-use (the passkeys-only bootstrap needs the TAP exactly once).",
        "• Authenticator: state=enabled, isSoftwareOathEnabled=false (avoid the weaker software-OATH path).",
        "• SMS / Voice / Email OTP: state=disabled. SMS especially is a known-weak factor; if your org needs any of these for break-glass, scope them via a separate policy and keep this category aligned to the hardened defaults.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Authentication methods overview",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-methods",
        },
        {
          label: "Microsoft Learn — FIDO2 compliance / attestation",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/concept-fido2-compliance",
        },
        {
          label: "Microsoft Learn — Temporary Access Pass",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/howto-authentication-temporary-access-pass",
        },
      ],
      resources: [
        {
          ...FIDO2,
          desired: {
            state: "enabled",
            isAttestationEnforced: true,
            isSelfServiceRegistrationAllowed: true,
          },
        },
        {
          ...AUTHENTICATOR,
          desired: { state: "enabled", isSoftwareOathEnabled: false },
        },
        {
          ...TAP,
          desired: {
            state: "enabled",
            // One-time use is not enforced at policy level so manually
            // issued helpdesk TAPs may be multi-use; IDemFlow's own
            // onboarding TAPs are always created single-use. The 8h
            // maximum lifetime is the compensating control.
            isUsableOnce: false,
            minimumLifetimeInMinutes: 60,
            maximumLifetimeInMinutes: 480,
          },
        },
        { ...SMS, desired: { state: "disabled" } },
        { ...VOICE, desired: { state: "disabled" } },
        { ...EMAIL, desired: { state: "disabled" } },
      ],
    },
    {
      id: "modern",
      displayName: "Modern",
      style: "balanced",
      summary:
        "Same as Phishing-resistant but allows Microsoft Authenticator software-OATH for orgs that haven't fully rolled out FIDO2.",
      rationale: [
        "Trade-off posture for environments still rolling out hardware FIDO2 keys:",
        "• Authenticator isSoftwareOathEnabled = true — admins can register OATH on the same Authenticator profile.",
        "• Everything else identical to Phishing-resistant — SMS / Voice / Email OTP stay off, FIDO2 attestation stays enforced.",
        "Pick this only when full FIDO2 rollout is months away. Keep migrating toward Phishing-resistant.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Microsoft Authenticator",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-authenticator-app",
        },
      ],
      resources: [
        {
          ...FIDO2,
          desired: {
            state: "enabled",
            isAttestationEnforced: true,
            isSelfServiceRegistrationAllowed: true,
          },
        },
        {
          ...AUTHENTICATOR,
          desired: { state: "enabled", isSoftwareOathEnabled: true },
        },
        {
          ...TAP,
          desired: {
            state: "enabled",
            // One-time use is not enforced at policy level so manually
            // issued helpdesk TAPs may be multi-use; IDemFlow's own
            // onboarding TAPs are always created single-use. The 8h
            // maximum lifetime is the compensating control.
            isUsableOnce: false,
            minimumLifetimeInMinutes: 60,
            maximumLifetimeInMinutes: 480,
          },
        },
        { ...SMS, desired: { state: "disabled" } },
        { ...VOICE, desired: { state: "disabled" } },
        { ...EMAIL, desired: { state: "disabled" } },
      ],
    },
  ],
};

// ── Category 3 — External Collaboration ─────────────────────────

const CROSS_TENANT_DEFAULT = {
  displayName: "Cross-Tenant Access — Default Configuration",
  graphEndpoint: "/policies/crossTenantAccessPolicy/default",
  readScopes: ["Policy.Read.All"],
  writeScopes: ["Policy.ReadWrite.CrossTenantAccess"],
  resourceType: "microsoft.entra.crossTenantAccessPolicyConfigurationDefault",
  portalUrl:
    "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/CompanyRelationshipsMenuBlade/~/CrossTenantAccessSettings",
};

const EXTERNAL_COLLAB_CATEGORY: BaselineCategory = {
  id: "external-collab",
  displayName: "External Collaboration",
  summary:
    "Cross-tenant defaults for B2B Collaboration (invite flow), B2B Direct Connect, and inbound trust evaluation.",
  tier: "T1",
  icon: "Globe",
  defaultPostureId: "balanced",
  postures: [
    {
      id: "balanced",
      displayName: "Balanced",
      style: "balanced",
      summary:
        "Trust inbound MFA / device compliance, B2B Direct Connect blocked by default, B2B Collab open.",
      rationale: [
        "Default Microsoft posture trusts no inbound claims, forcing every B2B sign-in to re-prompt MFA / device compliance — safe but breaks the user-experience promise of B2B. This posture:",
        "• inboundTrust.isMfaAccepted = true — accept partner-side MFA.",
        "• inboundTrust.isCompliantDeviceAccepted = true — same for device compliance.",
        "• B2B Direct Connect (in/out) = blocked by default — Direct Connect is opt-in; defaults should not silently allow it.",
        "B2B Collaboration (the explicit invite flow) remains allowed — that's the traditional path admins gate per-partner.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Cross-tenant access overview",
          url: "https://learn.microsoft.com/en-us/entra/external-id/cross-tenant-access-overview",
        },
        {
          label: "Microsoft Learn — Configure cross-tenant access",
          url: "https://learn.microsoft.com/en-us/entra/external-id/cross-tenant-access-settings-b2b-collaboration",
        },
      ],
      resources: [
        {
          ...CROSS_TENANT_DEFAULT,
          desired: {
            inboundTrust: {
              isMfaAccepted: true,
              isCompliantDeviceAccepted: true,
              isHybridAzureADJoinedDeviceAccepted: false,
            },
            b2bDirectConnectInbound: {
              usersAndGroups: {
                accessType: "blocked",
                targets: [{ target: "AllUsers", targetType: "user" }],
              },
              applications: {
                accessType: "blocked",
                targets: [
                  { target: "AllApplications", targetType: "application" },
                ],
              },
            },
            b2bDirectConnectOutbound: {
              usersAndGroups: {
                accessType: "blocked",
                targets: [{ target: "AllUsers", targetType: "user" }],
              },
              applications: {
                accessType: "blocked",
                targets: [
                  { target: "AllApplications", targetType: "application" },
                ],
              },
            },
          },
        },
      ],
    },
    {
      id: "closed",
      displayName: "Closed",
      style: "restrictive",
      summary:
        "Block both B2B Collaboration and Direct Connect by default — every partner must be explicitly allowed.",
      rationale: [
        "Most restrictive posture for high-sensitivity tenants (regulated industries, defence, etc.):",
        "• B2B Collaboration inbound = blocked by default — admins must explicitly permit each partner via per-partner cross-tenant access settings.",
        "• B2B Direct Connect (in/out) = blocked by default.",
        "• Inbound trust still accepts MFA / device compliance from the partners that ARE allowed, so legitimate B2B sign-ins remain low-friction.",
        "Operationally heavy — requires explicit per-partner configuration before any guest can be invited. Choose only when you have a known, finite partner list.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Configure inbound trust",
          url: "https://learn.microsoft.com/en-us/entra/external-id/cross-tenant-access-settings-b2b-collaboration",
        },
      ],
      resources: [
        {
          ...CROSS_TENANT_DEFAULT,
          desired: {
            inboundTrust: {
              isMfaAccepted: true,
              isCompliantDeviceAccepted: true,
              isHybridAzureADJoinedDeviceAccepted: false,
            },
            b2bCollaborationInbound: {
              usersAndGroups: {
                accessType: "blocked",
                targets: [{ target: "AllUsers", targetType: "user" }],
              },
              applications: {
                accessType: "blocked",
                targets: [
                  { target: "AllApplications", targetType: "application" },
                ],
              },
            },
            b2bDirectConnectInbound: {
              usersAndGroups: {
                accessType: "blocked",
                targets: [{ target: "AllUsers", targetType: "user" }],
              },
              applications: {
                accessType: "blocked",
                targets: [
                  { target: "AllApplications", targetType: "application" },
                ],
              },
            },
            b2bDirectConnectOutbound: {
              usersAndGroups: {
                accessType: "blocked",
                targets: [{ target: "AllUsers", targetType: "user" }],
              },
              applications: {
                accessType: "blocked",
                targets: [
                  { target: "AllApplications", targetType: "application" },
                ],
              },
            },
          },
        },
      ],
    },
  ],
};

// ── Category 4 — Authentication Strength (built-ins) ─────────────

const AUTH_STRENGTH_CATEGORY: BaselineCategory = {
  id: "auth-strength",
  displayName: "Authentication Strength",
  summary:
    "Built-in authentication strengths used by Conditional Access policies — verify-only because Microsoft Graph rejects PATCH on built-ins.",
  tier: "T0",
  icon: "ShieldCheck",
  defaultPostureId: "phishing-resistant-pinned",
  postures: [
    {
      id: "phishing-resistant-pinned",
      displayName: "Phishing-resistant (built-in pinned)",
      style: "restrictive",
      summary:
        "Verifies the built-in `Phishing-resistant MFA` strength still allows only windowsHelloForBusiness, fido2, x509CertificateMultiFactor.",
      rationale: [
        "The built-in `Phishing-resistant MFA` strength (id 00000000-0000-0000-0000-000000000004) is the canonical guardrail behind any CA policy gating T0 admin sign-ins.",
        "Microsoft allows admins to override the built-in strength's `allowedCombinations` via the portal — adding a weaker method silently downgrades every CA policy that references it.",
        "VERIFY-ONLY: built-in strengths are not editable via Microsoft Graph (only via the portal). If verify reports drift, an admin must reset the combinations manually in the Entra portal, or create a custom strength as a replacement.",
        "The CA policy that REFERENCES this strength is environment-specific and not part of this catalog — pair this with your own CA policy targeting your T0 admin groups.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Authentication strengths",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-strengths",
        },
        {
          label: "Microsoft Learn — Phishing-resistant authentication",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-phishing-resistant",
        },
      ],
      resources: [
        {
          displayName: "Phishing-resistant MFA (built-in)",
          graphEndpoint: `/policies/authenticationStrengthPolicies/${PHISHING_RESISTANT_MFA_STRENGTH_ID}`,
          readScopes: ["Policy.Read.All"],
          // No writeScopes — Microsoft Graph rejects PATCH on built-ins.
          resourceType: "microsoft.entra.authenticationStrengthPolicy",
          portalUrl:
            "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/AuthStrengthsMenuBlade/~/AuthStrengthPolicies",
          desired: {
            displayName: "Phishing-resistant MFA",
            allowedCombinations: [
              "windowsHelloForBusiness",
              "fido2",
              "x509CertificateMultiFactor",
            ],
          },
        },
      ],
    },
  ],
};

// ── Category 5 — Conditional Access ─────────────────────────────

/**
 * Shared resource template for the CA governance checks.
 *
 * All of them are aggregate resources: they run their own evaluator
 * (lib/baselines/caAggregateVerifier.ts) over the full policy list
 * rather than mapping to one Graph object. The `graphEndpoint` is
 * shared and serves as documentation — the Drift Overview prints it as
 * "GET …" and `resourceKey` disambiguates the siblings by their check.
 *
 * No `writeScopes`, deliberately and permanently. A wrong PATCH on a
 * Conditional Access policy can lock every admin out of the tenant, so
 * these checks report and never remediate; the apply pipeline skips
 * aggregate resources before it even looks at writability.
 */
const CA_RESOURCE_BASE = {
  graphEndpoint: "/identity/conditionalAccess/policies",
  kind: "aggregate-tier-compliance" as const,
  readScopes: ["Policy.Read.All"],
  portalUrl:
    "https://entra.microsoft.com/#view/Microsoft_AAD_ConditionalAccess/ConditionalAccessBlade/~/Policies",
  desired: {} as Record<string, unknown>,
};

/**
 * Conditional Access is the one category where a product-wide
 * recommendation cannot exist.
 *
 * The previous posture claimed to verify 10 EAM policies but compared
 * only `state` on a name-substring match — `conditions`, `grantControls`
 * and `sessionControls` were never looked at, so a policy with no grant
 * control at all passed. That is worse than no check: it reports a
 * safety property the tenant does not have.
 *
 * The reason is structural. CA policy bodies embed tenant-specific
 * GUIDs (groups, named locations, auth contexts, applications), and
 * whether a tenant puts every control in one policy or splits them
 * across many is a free and equally valid design decision. So the
 * desired state has to come FROM the tenant, and what IDemFlow can
 * contribute are checks that hold regardless of how the policies are
 * cut up.
 */
const CA_CATEGORY: BaselineCategory = {
  id: "conditional-access",
  displayName: "Conditional Access",
  summary:
    "Verifies your Conditional Access policies against your own desired state and two structural rules. Read-only: a wrong write here can lock every admin out of the tenant, so drift is reported and never applied.",
  tier: "T0",
  icon: "ScanEye",
  defaultPostureId: "tenant-defined",
  postures: [
    {
      id: "tenant-defined",
      displayName: "Tenant-defined",
      style: "restrictive",
      summary:
        "Checks policy names against your naming schema. Break-glass exclusion and snapshot-drift checks follow.",
      rationale: [
        "Conditional Access gets no opinionated baseline, because there is no correct universal answer: the same protection can be one policy or ten, and every policy body references group and location ids that only your tenant has.",
        "NAMING verifies each policy name against your schema, segment by segment, and cross-checks it against the policy body — a policy called '…-ReqMFA' that carries only session controls is reported, because the name tells an admin it enforces something it does not. The shipped schema is IDemFlow's default Conditional Access naming convention; a tenant with a different scheme configures its own.",
        "READ-ONLY by construction. These resources declare no write scopes, so there is no apply path to get wrong. Remediate on /tiering/ca or in the Entra portal.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Conditional Access policies",
          url: "https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-conditional-access-policies",
        },
        {
          label: "Microsoft Learn — Common Conditional Access policies",
          url: "https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-conditional-access-policy-common",
        },
      ],
      resources: [
        {
          ...CA_RESOURCE_BASE,
          displayName: "Break-glass exclusion coverage",
          aggregateCheck: { type: "ca-governance", check: "break-glass" },
          resourceType: "microsoft.entra.caBreakGlass",
          // Needs the declared accounts and their group memberships on
          // top of the policies — an account excluded through a group is
          // excluded just as validly as one named directly.
          readScopes: CA_GOVERNANCE_READ_SCOPES,
        },
        {
          ...CA_RESOURCE_BASE,
          displayName: "Drift against your approved snapshot",
          aggregateCheck: { type: "ca-governance", check: "snapshot" },
          resourceType: "microsoft.entra.caSnapshot",
        },
        {
          ...CA_RESOURCE_BASE,
          displayName: "Policy naming convention",
          aggregateCheck: { type: "ca-governance", check: "naming" },
          resourceType: "microsoft.entra.caNaming",
        },
      ],
    },
  ],
};

// ── Category 6 — PIM Tier Compliance (aggregate verifier) ───────

/**
 * Shared resource template for the 3 PIM tier-compliance resources
 * (T0/T1/T2). Each one is an aggregate-tier-compliance resource that
 * runs its own multi-fetch evaluator (see pimAggregateVerifier.ts):
 *   - takes the roles of the tier from the tier data
 *   - GETs PIM role-management policies with rules expanded
 *   - Runs evaluatePimTierCompliance against TIER_PIM_CONFIG
 *
 * These resources do NOT carry writeScopes — apply is verify-only by
 * design. Remediation lives on /tiering/pim where per-role context is
 * shown. The graphEndpoint is set to a sentinel-ish path that the
 * Drift Overview displays as "GET ..."; the verifier ignores it
 * because the multi-fetch is hardcoded.
 */
const PIM_RESOURCE_BASE = {
  // Verifier ignores this; we set it to the policies endpoint as
  // documentation and so DriftOverview's "GET <endpoint>" line stays
  // useful. Read scopes are the union of what the verifier touches
  // (PIM policies + CA policies for authentication contexts) so MSAL
  // consents once.
  graphEndpoint:
    "/policies/roleManagementPolicies?$filter=scopeId eq '/' and scopeType eq 'Directory'&$expand=rules",
  kind: "aggregate-tier-compliance" as const,
  readScopes: ["RoleManagement.Read.Directory", "Policy.Read.All"],
  // No writeScopes — aggregate verify-only by design.
  resourceType: "microsoft.entra.pimTierCompliance",
  portalUrl:
    "https://entra.microsoft.com/#view/Microsoft_Azure_PIMCommon/ResourceMenuBlade/~/aadmigratedroles",
  desired: {} as Record<string, unknown>,
};

const PIM_CATEGORY: BaselineCategory = {
  id: "pim-tier-compliance",
  displayName: "PIM Tier Compliance",
  summary:
    "Aggregate verification of PIM role-management policies against the per-tier PIM targets. For each tier, the policy of every role the tier data puts into it is checked against the per-tier constraints (max activation duration, MFA-on-activation, justification, approval, permanent-active). Verify-only — remediation lives on /tiering/pim.",
  tier: "T0",
  icon: "KeyRound",
  defaultPostureId: "eam-v2-2",
  postures: [
    {
      id: "eam-v2-2",
      displayName: "Tiers (T0/T1/T2)",
      style: "restrictive",
      summary:
        "One synthetic resource per tier. Each verifies all role-management policies for roles the tier data classifies into that tier against TIER_PIM_CONFIG. Apply is intentionally not wired — fix individual role policies on /tiering/pim.",
      rationale: [
        "PIM is structurally different from singleton resources: each of ~150 directory roles has its own policy with deeply nested rules. Modelling 150+ resources in the catalog would flood the Drift Overview without giving more value than the bespoke /tiering/pim page.",
        "Instead the catalog ships three aggregate-tier-compliance resources, one per tier. Each resource's verify runs the full per-role iteration internally and reports a single per-tier verdict. Drifts are emitted as `<tier>.<check-id>` synthetic property names so the standard diff viewer works.",
        "Constraints checked per tier (TIER_PIM_CONFIG):",
        "• max activation duration (worst-case across roles ≤ tier target)",
        "• MFA on activation required by all roles",
        "• justification required (when the tier target expects it)",
        "• approval required (when the tier target expects it)",
        "• permanent-active assignments — never on T1, only by exception on T0/T2",
        "Which roles each tier holds comes from IDemFlow's tier data, derived by its own rules from Microsoft's role definitions and matched by role template id.",
        "Apply is NOT wired through the engine. Remediation requires per-role context (which role, which rule, which value) that only /tiering/pim shows. The Drift Overview surfaces the score and deep-links there.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Microsoft Entra Privileged Identity Management",
          url: "https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-configure",
        },
        {
          label: "Microsoft Learn — Enterprise access model",
          url: "https://learn.microsoft.com/en-us/security/privileged-access-workstations/privileged-access-access-model",
        },
      ],
      resources: [
        {
          ...PIM_RESOURCE_BASE,
          displayName: "PIM T0 roles — path to Global Admin",
          aggregateCheck: { type: "pim-tier", tier: "t0" },
        },
        {
          ...PIM_RESOURCE_BASE,
          displayName: "PIM T1 roles — privileged, no path to Global Admin of its own",
          aggregateCheck: { type: "pim-tier", tier: "t1" },
        },
        {
          ...PIM_RESOURCE_BASE,
          displayName: "PIM T2 roles — limited or read-only",
          aggregateCheck: { type: "pim-tier", tier: "t2" },
        },
      ],
    },
  ],
};

// ── Category 7 — Application Policies ──────────────────────────

/**
 * Verify-only by design (ADR 0023): apply would PATCH whole restriction
 * arrays and would have to pick an enforcement date, which decides whether
 * existing apps' next secret rotation fails. Both resources compare by an
 * IDemFlow rule (lib/baselines/appPolicyComparison.ts), not the generic diff.
 */
const APP_MANAGEMENT_POLICY_BASE: Omit<BaselineResource, "desired"> = {
  displayName: "Default app management policy",
  graphEndpoint: "/policies/defaultAppManagementPolicy",
  // Audiences, service principal credentials and the audit state exist on beta only (backlog P38).
  beta: true,
  comparison: "app-management-policy",
  readScopes: ["Policy.Read.All"],
  resourceType: "microsoft.entra.tenantAppManagementPolicy",
  portalUrl: "https://aka.ms/app-mgmt-policy-ux",
};

/**
 * User consent lives on the authorization policy, but not in the Tenant
 * Authorization category: its apply PATCHes `defaultUserRolePermissions`
 * whole and would delete the owned-resource consent entries that share the
 * array. Own resourceType, so Tenant Authorization's severity rules stay its own.
 */
const USER_CONSENT_BASE: Omit<BaselineResource, "desired"> = {
  displayName: "User consent for applications",
  graphEndpoint: "/policies/authorizationPolicy",
  comparison: "user-consent",
  readScopes: ["Policy.Read.All"],
  resourceType: "microsoft.entra.userConsentSetting",
  portalUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/ConsentPoliciesMenuBlade/~/UserSettings",
};

/** Credential restrictions shared by both postures' app and service principal sides. */
const BLOCK_CUSTOM_PASSWORDS = { restrictionType: "customPasswordAddition", state: "enabled" };
const CERTIFICATE_MAX_ONE_YEAR = { restrictionType: "asymmetricKeyLifetime", state: "enabled", maxLifetime: "P365D" };

const APP_POLICIES_CATEGORY: BaselineCategory = {
  id: "app-policies",
  displayName: "Application Policies",
  summary:
    "How apps may be configured (client secrets, credential lifetimes, multitenant and consumer apps, identifier URIs) and whether users may consent to apps themselves — verify-only, fixed in the Entra admin center.",
  tier: "T1",
  icon: "AppWindow",
  defaultPostureId: "balanced",
  postures: [
    {
      id: "balanced",
      displayName: "Balanced",
      style: "balanced",
      summary:
        "Client secrets allowed but short-lived, no custom passwords, no consumer-account apps, no credentials on other tenants' apps, user consent as Microsoft manages it.",
      rationale: [
        "For tenants whose apps still need client secrets. Every restriction must apply to all apps: one that applies only to apps created after a date leaves the existing ones unprotected and counts as drift.",
        "• Password and symmetric key lifetime ≤ 180 days, apps and service principals — a leaked secret expires within half a year.",
        "• Custom passwords blocked — only Entra-generated secrets, no guessable ones set by legacy PowerShell.",
        "• Certificate lifetime ≤ 365 days.",
        "• Consumer-account (personal Microsoft account) apps blocked.",
        "• Identifier URIs must carry a unique tenant identifier (Microsoft enables this in many tenants itself).",
        "• No credentials added to the service principals of apps from other tenants — a classic backdoor into a third-party app.",
        "• User consent: only Microsoft's managed policy (no Mail, Files, Sites, Chat or Calendar permissions) and its mail-client policy.",
        "A stricter setting counts as compliant: blocked passwords satisfy the lifetime cap.",
        "VERIFY-ONLY: fix drift in the Entra admin center (Enterprise apps › Application policies, and › Consent and permissions).",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Configure app management policies",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-app-management-policies",
        },
        {
          label: "Microsoft Learn — Configure user consent",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-user-consent",
        },
      ],
      resources: [
        {
          ...APP_MANAGEMENT_POLICY_BASE,
          desired: {
            isEnabled: true,
            applicationRestrictions: {
              passwordCredentials: [
                { restrictionType: "passwordLifetime", state: "enabled", maxLifetime: "P180D" },
                { restrictionType: "symmetricKeyLifetime", state: "enabled", maxLifetime: "P180D" },
                BLOCK_CUSTOM_PASSWORDS,
              ],
              keyCredentials: [CERTIFICATE_MAX_ONE_YEAR],
              audiences: { personalMicrosoftAccount: { state: "enabled" } },
              identifierUris: { uriAdditionWithoutUniqueTenantIdentifier: { state: "enabled" } },
            },
            servicePrincipalRestrictions: {
              passwordCredentials: [
                { restrictionType: "passwordLifetime", state: "enabled", maxLifetime: "P180D" },
                { restrictionType: "symmetricKeyLifetime", state: "enabled", maxLifetime: "P180D" },
                BLOCK_CUSTOM_PASSWORDS,
              ],
              keyCredentials: [CERTIFICATE_MAX_ONE_YEAR],
              credentials: { foreignServicePrincipalCredentialAddition: { state: "enabled" } },
            },
          },
        },
        {
          ...USER_CONSENT_BASE,
          desired: {
            defaultUserRolePermissions: {
              // Microsoft documents the mail-client policy id in two spellings; Graph's could not be read (DEV 2026-12-01).
              permissionGrantPoliciesAssigned: [
                "ManagePermissionGrantsForSelf.microsoft-user-default-recommended",
                "ManagePermissionGrantsForSelf.microsoft-user-default-allow-consent-apps",
                "ManagePermissionGrantsForSelf.microsoft-user-allow-default-consent-apps",
              ],
            },
          },
        },
      ],
    },
    {
      id: "hardened",
      displayName: "Hardened",
      style: "restrictive",
      summary:
        "No client secrets at all, no multitenant or consumer apps, no credentials on service principals, no custom identifier URIs, no user consent.",
      rationale: [
        "Apps authenticate with certificates, federated credentials or managed identities only. Every restriction must apply to all apps.",
        "• Password and symmetric key addition blocked, apps and service principals.",
        "• Custom passwords blocked; certificate lifetime ≤ 365 days.",
        "• Multitenant and consumer-account apps blocked — an app must name the tenants it serves.",
        "• Identifier URIs: only the default `api://{appId}` form, and only with a unique tenant identifier.",
        "• No credentials added to any service principal, of every kind — credentials belong on the app registration.",
        "• User consent off: users request admin consent instead.",
        "IDemFlow's own backend: blocking passwords also blocks its client secret. Exempt its app registration with a custom app management policy, or run the backend with a managed identity (backlog I11).",
        "VERIFY-ONLY: fix drift in the Entra admin center (Enterprise apps › Application policies, and › Consent and permissions).",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Configure app management policies",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-app-management-policies",
        },
        {
          label: "Microsoft Learn — Restrict multitenant apps",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/restrict-multitenant-apps",
        },
        {
          label: "Microsoft Learn — Configure user consent",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-user-consent",
        },
      ],
      resources: [
        {
          ...APP_MANAGEMENT_POLICY_BASE,
          desired: {
            isEnabled: true,
            applicationRestrictions: {
              passwordCredentials: [
                { restrictionType: "passwordAddition", state: "enabled" },
                { restrictionType: "symmetricKeyAddition", state: "enabled" },
                BLOCK_CUSTOM_PASSWORDS,
              ],
              keyCredentials: [CERTIFICATE_MAX_ONE_YEAR],
              audiences: {
                azureAdMultipleOrgs: { state: "enabled" },
                personalMicrosoftAccount: { state: "enabled" },
              },
              identifierUris: {
                uriAdditionWithoutUniqueTenantIdentifier: { state: "enabled" },
                nonDefaultUriAddition: { state: "enabled" },
              },
            },
            servicePrincipalRestrictions: {
              passwordCredentials: [
                { restrictionType: "passwordAddition", state: "enabled" },
                { restrictionType: "symmetricKeyAddition", state: "enabled" },
                BLOCK_CUSTOM_PASSWORDS,
              ],
              keyCredentials: [CERTIFICATE_MAX_ONE_YEAR],
              credentials: {
                foreignServicePrincipalCredentialAddition: { state: "enabled" },
                credentialAddition: { state: "enabled", excludePasswordCredentials: false, excludeKeyCredentials: false },
              },
            },
          },
        },
        {
          ...USER_CONSENT_BASE,
          desired: { defaultUserRolePermissions: { permissionGrantPoliciesAssigned: [] } },
        },
      ],
    },
  ],
};

// ── Master registry ─────────────────────────────────────────────

/**
 * All shipped categories, ordered by tier (most privileged first) so
 * the UI can render top-to-bottom with the highest-impact controls
 * first.
 */
export const POSTURE_CATALOG: ReadonlyArray<BaselineCategory> = [
  TENANT_AUTHZ_CATEGORY,
  AUTH_METHODS_CATEGORY,
  AUTH_STRENGTH_CATEGORY,
  CA_CATEGORY,
  PIM_CATEGORY,
  EXTERNAL_COLLAB_CATEGORY,
  APP_POLICIES_CATEGORY,
];

/** O(1) lookup for routing / detail dialogs */
export const CATEGORY_BY_ID: Record<string, BaselineCategory> =
  Object.fromEntries(POSTURE_CATALOG.map((c) => [c.id, c]));

