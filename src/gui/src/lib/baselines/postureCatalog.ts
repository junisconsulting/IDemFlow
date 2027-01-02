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
 *   - `summary` and `rationale` follow the writing rules of ASD-STE100:
 *     at most 25 words a sentence (tests/posture-catalog-prose.test.ts),
 *     one statement a sentence, active voice, no dash-joined clauses, and
 *     one term for one thing ("Conditional Access policy", "Microsoft
 *     Entra admin center", "drift").
 */

import type { BaselineCategory, BaselineResource } from "@/types/baselines";
import { CA_GOVERNANCE_READ_SCOPES } from "@/config/authConfig";
import { GROUP_SETTINGS_ENDPOINT } from "@/lib/baselines/groupSettings";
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
 * `allowEmailVerifiedUsersToJoinOrganization`, `allowUserConsentForRiskyApps`,
 * `allowedToUseSSPR`) live on other blades or only in Graph.
 */
const AUTHZ_POLICY_BASE = {
  displayName: "Tenant Authorization Policy",
  graphEndpoint: "/policies/authorizationPolicy",
  readScopes: ["Policy.Read.All"],
  writeScopes: ["Policy.ReadWrite.Authorization"],
  resourceType: "microsoft.entra.authorizationPolicy",
  // A tenant that never set it reads null (DEV 2027-01-02); Microsoft documents the default as false.
  nullMeans: { allowUserConsentForRiskyApps: false },
  portalUrl:
    "https://entra.microsoft.com/#view/Microsoft_AAD_UsersAndTenants/UserManagementMenuBlade/~/UserSettings",
};

const TENANT_AUTHZ_CATEGORY: BaselineCategory = {
  id: "tenant-authz",
  displayName: "Tenant Authorization",
  summary:
    "Tenant-wide settings for default user permissions, guest invitations and the legacy MSOL PowerShell back door.",
  tier: "T0",
  icon: "Shield",
  defaultPostureId: "hardened",
  postures: [
    {
      id: "hardened",
      displayName: "Hardened",
      style: "restrictive",
      summary:
        "Users cannot create apps, tenants or security groups. MSOL PowerShell is blocked. Guest invitations and guest directory reads are restricted. Administrators cannot reset their own password.",
      rationale: [
        "Closes the tenant-wide back doors that attackers use most:",
        "• allowedToCreateApps = false: users cannot create apps. This closes the consent-grant attack path.",
        "• allowedToCreateTenants = false: internal users cannot create tenants. This stops tenant sprawl.",
        "• allowedToCreateSecurityGroups = false: only admins create security groups. This lets you enforce the naming convention.",
        "• blockMsolPowerShell = true: blocks the deprecated MSOL PowerShell module, which has weaker auditing.",
        "• allowUserConsentForRiskyApps = false: users cannot consent to an app that Microsoft rates as risky.",
        "• allowedToUseSSPR = false: administrators can no longer reset their own password. Another administrator must reset it. This setting affects administrators only. Exclude them from the password reset policy for users, or Entra still asks them to register. The change can take up to 60 minutes.",
        "Also: allowInvitesFrom = adminsAndGuestInviters and guestUserRoleId = RestrictedGuest. These limit the external-collaboration surface and what guests can read.",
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
        {
          label: "Microsoft Learn — Risk-based step-up consent",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-risk-based-step-up-consent",
        },
        {
          label: "Microsoft Learn — Password reset policies for administrators",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/concept-sspr-policy",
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
            allowUserConsentForRiskyApps: false,
            allowedToUseSSPR: false,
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
        "Same hardening as Hardened, but users can create security groups for their own teams, and administrators may reset their own password.",
      rationale: [
        "Like Hardened, with two relaxations:",
        "• allowedToCreateSecurityGroups = true: users create their own collaboration groups without a ticket. The create flow of the Groups module enforces the naming convention, not a general block.",
        "• allowedToUseSSPR is not checked: whether administrators may reset their own password stays your decision.",
        "All other guardrails stay hardened: apps, tenants, consent to risky apps, MSOL PowerShell and guest restrictions.",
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
            allowUserConsentForRiskyApps: false,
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

const PASSWORD = {
  displayName: "Password",
  graphEndpoint:
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Password",
  // allowPasswordChangeAfterSecureSignIn exists on beta only: v1.0 answers this endpoint 200 with an empty body (DEV 2026-12-16).
  beta: true as const,
  // Without P1 or P2 the GET answers false and a PATCH 400 badRequest (seen live 2026-12-16).
  requiresLicense: "P1" as const,
  readScopes: ["Policy.Read.AuthenticationMethod"],
  writeScopes: ["Policy.ReadWrite.AuthenticationMethod"],
  resourceType: "microsoft.entra.authenticationMethodPolicyPassword",
  portalUrl: AUTH_METHODS_PORTAL,
  odataType: "#microsoft.graph.passwordAuthenticationMethodConfiguration",
};

/** Microsoft's "Report suspicious activity": the same target state in both postures. */
const REPORT_SUSPICIOUS_ACTIVITY: BaselineResource = {
  displayName: "Report suspicious activity",
  graphEndpoint: "/policies/authenticationMethodsPolicy",
  // reportSuspiciousActivitySettings exists on beta only: v1.0 answers 200 without it (DEV 2027-01-02, backlog P42).
  beta: true,
  // Microsoft Learn names P1 as the minimum licence; the user risk a report raises needs P2.
  requiresLicense: "P1",
  readScopes: ["Policy.Read.AuthenticationMethod"],
  // No writeScopes: that a PATCH changes only this setting is not proven yet (backlog P42).
  resourceType: "microsoft.entra.reportSuspiciousActivity",
  portalUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/AuthenticationMethodsMenuBlade/~/AuthMethodsSettings",
  desired: { reportSuspiciousActivitySettings: { state: "enabled", includeTarget: { id: "all_users" } } },
};

/** Smart lockout: Microsoft's defaults as the weakest accepted values, in both postures. */
const PASSWORD_PROTECTION: BaselineResource = {
  displayName: "Password protection",
  graphEndpoint: GROUP_SETTINGS_ENDPOINT,
  comparison: "group-settings",
  // Smart lockout is always on; Microsoft Learn names P1 for changing its values.
  requiresLicense: "P1",
  readScopes: ["Directory.Read.All"],
  // No writeScopes: these values share one object with the banned password list, which IDemFlow never keeps.
  resourceType: "microsoft.entra.passwordRuleSettings",
  portalUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/AuthenticationMethodsMenuBlade/~/PasswordProtection",
  desired: { LockoutThreshold: 10, LockoutDurationInSeconds: 60 },
};

const AUTH_METHODS_CATEGORY: BaselineCategory = {
  id: "auth-methods",
  displayName: "Authentication Methods",
  summary:
    "Tenant-wide authentication method policies for FIDO2, Authenticator, Temporary Access Pass (TAP), password change and the legacy SMS, Voice and Email OTP methods. Also covers smart lockout and whether users can report a suspicious MFA prompt.",
  tier: "T0",
  icon: "Fingerprint",
  defaultPostureId: "phishing-resistant",
  postures: [
    {
      id: "phishing-resistant",
      displayName: "Phishing-resistant",
      style: "restrictive",
      summary:
        "Enforces FIDO2 attestation. Caps the TAP lifetime at 1 to 8 hours and does not enforce one-time use. Disables SMS, Voice and Email OTP tenant-wide.",
      rationale: [
        "The strongest posture without a separate scope for each method:",
        "• FIDO2: state=enabled, isAttestationEnforced=true. Users can register their keys themselves.",
        "• TAP: lifetime capped at 60 to 480 minutes (8 hours). The policy does not enforce one-time use (isUsableOnce=false), so a TAP that the helpdesk issues by hand can be multi-use. IDemFlow always creates the TAPs of admin onboarding as single-use, because the passkeys-only bootstrap needs a TAP exactly once.",
        "• Authenticator: state=enabled, isSoftwareOathEnabled=false. This avoids the weaker software OATH path.",
        "• Password: allowPasswordChangeAfterSecureSignIn=true. A user who signed in with a strong method can change the password without the current one. This removes the reason to reset a forgotten password through SSPR or the helpdesk. The setting is in preview and needs Entra ID P1 or P2.",
        "• Report suspicious activity: state=enabled for all users. A user can report an MFA prompt that they did not start. With Entra ID P2, Microsoft Entra ID Protection then sets the user to high risk. The state `default` (Microsoft managed) means disabled today, so it counts as drift. Verify only: change it in the Microsoft Entra admin center.",
        "• Password protection: smart lockout locks an account after at most 10 failed sign-ins (LockoutThreshold), for at least 60 seconds (LockoutDurationInSeconds). These are the Microsoft defaults. A stricter value is compliant. A change needs Entra ID P1 or P2. Verify only: change it in the Microsoft Entra admin center.",
        "• SMS, Voice and Email OTP: state=disabled. SMS is a known weak factor. If your organization needs one of these for break-glass accounts, scope it with a separate policy. Keep this category on the hardened defaults.",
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
        {
          label: "Microsoft Learn — Report suspicious activity",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/howto-mfa-mfasettings#report-suspicious-activity",
        },
        {
          label: "Microsoft Learn — Smart lockout",
          url: "https://learn.microsoft.com/en-us/entra/identity/authentication/howto-password-smart-lockout",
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
        { ...PASSWORD, desired: { allowPasswordChangeAfterSecureSignIn: true } },
        REPORT_SUSPICIOUS_ACTIVITY,
        PASSWORD_PROTECTION,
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
        "Same as Phishing-resistant, but allows Microsoft Authenticator software OATH for organizations that have not fully rolled out FIDO2.",
      rationale: [
        "A trade-off posture for organizations that still roll out hardware FIDO2 keys:",
        "• Authenticator isSoftwareOathEnabled = true: admins can register OATH on the same Authenticator profile.",
        "• All other settings are the same as in Phishing-resistant: SMS, Voice and Email OTP stay off, and FIDO2 attestation stays enforced.",
        "Use this posture only when the full FIDO2 rollout is months away. Continue the move to Phishing-resistant.",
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
        { ...PASSWORD, desired: { allowPasswordChangeAfterSecureSignIn: true } },
        REPORT_SUSPICIOUS_ACTIVITY,
        PASSWORD_PROTECTION,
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

/** Guests as owners of Microsoft 365 groups: off in both postures, as Microsoft ships it. */
const GUEST_GROUP_OWNERS: BaselineResource = {
  displayName: "Guests as group owners",
  graphEndpoint: GROUP_SETTINGS_ENDPOINT,
  comparison: "group-settings",
  // Microsoft Learn names P1 for this setting.
  requiresLicense: "P1",
  readScopes: ["Directory.Read.All"],
  // No writeScopes and no portalUrl: Microsoft Learn documents the change through Graph and PowerShell only.
  resourceType: "microsoft.entra.groupUnifiedSettings",
  desired: { AllowGuestsToBeGroupOwner: false },
};

const GUEST_GROUP_OWNERS_RATIONALE =
  "• AllowGuestsToBeGroupOwner = false: a guest cannot be an owner of a Microsoft 365 group. This is the Microsoft default. The setting needs Entra ID P1 or P2. Verify only: change it with Microsoft Graph PowerShell.";

const GROUP_SETTINGS_REFERENCE = {
  label: "Microsoft Learn — Group settings",
  url: "https://learn.microsoft.com/en-us/entra/identity/users/groups-settings-cmdlets",
};

const EXTERNAL_COLLAB_CATEGORY: BaselineCategory = {
  id: "external-collab",
  displayName: "External Collaboration",
  summary:
    "Cross-tenant defaults for B2B Collaboration (the invitation flow), B2B Direct Connect and inbound trust. Also covers whether guests can own Microsoft 365 groups.",
  tier: "T1",
  icon: "Globe",
  defaultPostureId: "balanced",
  postures: [
    {
      id: "balanced",
      displayName: "Balanced",
      style: "balanced",
      summary:
        "Trusts inbound MFA and device compliance. Blocks B2B Direct Connect by default. Keeps B2B Collaboration open.",
      rationale: [
        "The Microsoft default trusts no inbound claims. Every B2B sign-in then asks again for MFA and device compliance. This is safe, but B2B users get a poor sign-in experience. This posture sets:",
        "• inboundTrust.isMfaAccepted = true: accepts MFA from the partner tenant.",
        "• inboundTrust.isCompliantDeviceAccepted = true: accepts device compliance from the partner tenant.",
        "• B2B Direct Connect (inbound and outbound) = blocked by default. Direct Connect is opt-in, so the defaults must not allow it silently.",
        GUEST_GROUP_OWNERS_RATIONALE,
        "B2B Collaboration (the explicit invitation flow) stays allowed. This is the usual path, and admins control it for each partner.",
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
        GROUP_SETTINGS_REFERENCE,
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
        GUEST_GROUP_OWNERS,
      ],
    },
    {
      id: "closed",
      displayName: "Closed",
      style: "restrictive",
      summary:
        "Blocks B2B Collaboration and B2B Direct Connect by default. You must allow each partner explicitly.",
      rationale: [
        "The most restrictive posture, for high-sensitivity tenants such as regulated industries and defence:",
        "• B2B Collaboration inbound = blocked by default. Admins allow each partner explicitly in the cross-tenant access settings of that partner.",
        "• B2B Direct Connect (inbound and outbound) = blocked by default.",
        "• Inbound trust still accepts MFA and device compliance from the allowed partners, so their B2B sign-ins stay low-friction.",
        GUEST_GROUP_OWNERS_RATIONALE,
        "This posture needs much operational work: you must configure each partner before you can invite a guest. Use it only when you have a known, finite list of partners.",
      ].join("\n"),
      references: [
        {
          label: "Microsoft Learn — Configure inbound trust",
          url: "https://learn.microsoft.com/en-us/entra/external-id/cross-tenant-access-settings-b2b-collaboration",
        },
        GROUP_SETTINGS_REFERENCE,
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
        GUEST_GROUP_OWNERS,
      ],
    },
  ],
};

// ── Category 4 — Authentication Strength (built-ins) ─────────────

const AUTH_STRENGTH_CATEGORY: BaselineCategory = {
  id: "auth-strength",
  displayName: "Authentication Strength",
  summary:
    "Built-in authentication strengths that Conditional Access policies use. Verify only, because Microsoft Graph refuses changes to built-in strengths.",
  tier: "T0",
  icon: "ShieldCheck",
  defaultPostureId: "phishing-resistant-pinned",
  postures: [
    {
      id: "phishing-resistant-pinned",
      displayName: "Phishing-resistant (built-in pinned)",
      style: "restrictive",
      summary:
        "Verifies that the built-in `Phishing-resistant MFA` strength still allows only windowsHelloForBusiness, fido2 and x509CertificateMultiFactor.",
      rationale: [
        "The built-in `Phishing-resistant MFA` strength (id 00000000-0000-0000-0000-000000000004) is the standard guardrail for Conditional Access policies that protect T0 admin sign-ins.",
        "Admins can change the `allowedCombinations` of this built-in strength in the Microsoft Entra admin center. A weaker method added there silently weakens every Conditional Access policy that uses the strength.",
        "Verify only: Microsoft Graph cannot change built-in strengths, only the Microsoft Entra admin center can. If verify reports drift, reset the combinations in the Microsoft Entra admin center, or replace the strength with a custom strength.",
        "The Conditional Access policy that uses this strength depends on your environment, so this catalog does not contain it. Pair this strength with your own Conditional Access policy for your T0 admin groups.",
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
    "Verifies your Conditional Access policies against your own desired state and two structural rules. Read only: IDemFlow reports drift and never applies a fix, because a wrong write can lock every admin out of the tenant.",
  tier: "T0",
  icon: "ScanEye",
  defaultPostureId: "tenant-defined",
  postures: [
    {
      id: "tenant-defined",
      displayName: "Tenant-defined",
      style: "restrictive",
      summary:
        "Checks policy names against your naming schema. Break-glass exclusion and snapshot drift checks follow.",
      rationale: [
        "Conditional Access has no fixed baseline, because no answer is correct for every tenant. The same protection can be one policy or ten. Every policy also refers to group and location IDs that only your tenant has.",
        "The naming check verifies each policy name against your schema, segment by segment. It also compares the name with the policy body. A policy called '…-ReqMFA' that has only session controls is reported, because its name tells admins that it enforces something it does not enforce. The shipped schema is IDemFlow's default Conditional Access naming convention. A tenant with a different schema configures its own.",
        "Read only by design: these resources declare no write scopes, so no apply path can go wrong. Fix drift on /tiering/ca or in the Microsoft Entra admin center.",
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
    "Verifies the PIM role management policies against the PIM targets of each tier. For each tier, IDemFlow checks the policy of every role that the tier data puts into that tier. The checks are maximum activation duration, MFA on activation, justification, approval and permanent active assignments. Verify only: fix drift on /tiering/pim.",
  tier: "T0",
  icon: "KeyRound",
  defaultPostureId: "eam-v2-2",
  postures: [
    {
      id: "eam-v2-2",
      displayName: "Tiers (T0/T1/T2)",
      style: "restrictive",
      summary:
        "One resource per tier. Each checks the role management policies of all roles that the tier data puts into that tier against the tier's PIM targets. IDemFlow does not apply fixes here: fix each role policy on /tiering/pim.",
      rationale: [
        "PIM is different from single-object resources: each of the ~150 directory roles has its own policy with deeply nested rules. 150 or more resources in the catalog would flood the Drift Overview. They would give no more value than the dedicated page /tiering/pim.",
        "Instead, the catalog has three resources, one for each tier. The verify of each resource checks every role internally and reports one result for the tier. Each drift has a property name of the form `<tier>.<check-id>`, so the standard drift view can show it.",
        "Checks for each tier:",
        "• Maximum activation duration: the worst value across the roles is at most the tier target.",
        "• MFA on activation: all roles require it.",
        "• Justification: required, when the tier target asks for it.",
        "• Approval: required, when the tier target asks for it.",
        "• Permanent active assignments: never on T1, only as an exception on T0 and T2.",
        "IDemFlow's tier data sets which roles each tier holds. IDemFlow derives that data with its own rules from Microsoft's role definitions and matches roles by role template ID.",
        "The engine does not apply fixes for PIM. A fix needs the context of each role: which role, which rule, which value. Only /tiering/pim shows that context. The Drift Overview shows the score and links there.",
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
 * existing apps' next secret rotation fails. This policy and user consent
 * compare by an IDemFlow rule (lib/baselines/appPolicyComparison.ts), not the
 * generic diff.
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

/**
 * The admin consent workflow: the same target state in both postures. Verify
 * only, because switching it on needs reviewers and the admin must choose them.
 */
const ADMIN_CONSENT_WORKFLOW: BaselineResource = {
  displayName: "Admin consent workflow",
  graphEndpoint: "/policies/adminConsentRequestPolicy",
  readScopes: ["Policy.Read.All"],
  resourceType: "microsoft.entra.adminConsentRequestPolicy",
  portalUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/ConsentPoliciesMenuBlade/~/AdminConsentSettings",
  desired: { isEnabled: true, notifyReviewers: true, remindersEnabled: true },
};

/** Credential restrictions shared by both postures' app and service principal sides. */
const BLOCK_CUSTOM_PASSWORDS = { restrictionType: "customPasswordAddition", state: "enabled" };
const CERTIFICATE_MAX_ONE_YEAR = { restrictionType: "asymmetricKeyLifetime", state: "enabled", maxLifetime: "P365D" };

const APP_POLICIES_CATEGORY: BaselineCategory = {
  id: "app-policies",
  displayName: "Application Policies",
  summary:
    "How apps may be configured and whether users may consent to apps themselves. This covers client secrets, credential lifetimes, multitenant and consumer apps, identifier URIs and the admin consent workflow. Verify only: fix drift in the Microsoft Entra admin center.",
  tier: "T1",
  icon: "AppWindow",
  defaultPostureId: "balanced",
  postures: [
    {
      id: "balanced",
      displayName: "Balanced",
      style: "balanced",
      summary:
        "Client secrets allowed but short-lived. No custom passwords, no consumer-account apps and no credentials on the apps of other tenants. User consent as Microsoft manages it, with the admin consent workflow on.",
      rationale: [
        "For tenants whose apps still need client secrets. Each restriction must apply to all apps. A restriction only for apps created after a date leaves the existing apps unprotected, and counts as drift.",
        "• Password and symmetric key lifetime ≤ 180 days, for apps and service principals. A leaked secret expires within half a year.",
        "• Custom passwords blocked: only Entra creates secrets, so legacy PowerShell cannot set a guessable one.",
        "• Certificate lifetime ≤ 365 days.",
        "• Consumer-account apps (personal Microsoft account) blocked.",
        "• Identifier URIs must contain a unique tenant identifier. Microsoft turns this on itself in many tenants.",
        "• No credentials added to the service principals of apps from other tenants. Such a credential is a classic back door into a third-party app.",
        "• User consent: only Microsoft's managed policy (no Mail, Files, Sites, Chat or Calendar permissions) and its mail-client policy.",
        "• Admin consent workflow on, with mails and reminders to the reviewers. Users can then request an app that they may not consent to. Choose the reviewers yourself: IDemFlow does not check them.",
        "A stricter setting counts as compliant. For example, blocked passwords meet the lifetime cap.",
        "Verify only: fix drift in the Microsoft Entra admin center (Enterprise apps › Application policies, and › Consent and permissions).",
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
        {
          label: "Microsoft Learn — Configure the admin consent workflow",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-admin-consent-workflow",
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
        ADMIN_CONSENT_WORKFLOW,
      ],
    },
    {
      id: "hardened",
      displayName: "Hardened",
      style: "restrictive",
      summary:
        "No client secrets, no multitenant or consumer apps, no credentials on service principals, no custom identifier URIs and no user consent. The admin consent workflow is on.",
      rationale: [
        "Apps authenticate only with certificates, federated credentials or managed identities. Each restriction must apply to all apps.",
        "• Adding passwords and symmetric keys blocked, for apps and service principals.",
        "• Custom passwords blocked. Certificate lifetime ≤ 365 days.",
        "• Multitenant and consumer-account apps blocked: each app must name the tenants it serves.",
        "• Identifier URIs: only the default `api://{appId}` form, and only with a unique tenant identifier.",
        "• No credentials added to any service principal of any kind. Credentials belong on the app registration.",
        "• User consent off: users request admin consent instead.",
        "• Admin consent workflow on, with mails and reminders to the reviewers. Without it, users have no way to send that request. Choose the reviewers yourself: IDemFlow does not check them.",
        "IDemFlow's own backend: blocking passwords also blocks its client secret. Exempt its app registration with a custom app management policy, or run the backend with a managed identity (backlog I11).",
        "Verify only: fix drift in the Microsoft Entra admin center (Enterprise apps › Application policies, and › Consent and permissions).",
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
        {
          label: "Microsoft Learn — Configure the admin consent workflow",
          url: "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-admin-consent-workflow",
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
        ADMIN_CONSENT_WORKFLOW,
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

