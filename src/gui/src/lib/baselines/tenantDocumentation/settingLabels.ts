/**
 * Tenant documentation: plain-language labels for every setting the posture
 * catalog verifies (visuals spec 6–8).
 *
 * Labels follow the Microsoft Entra admin center wording where the admin
 * center shows the setting (looked up on Microsoft Learn); a setting the
 * admin center does not show carries a short plain label marked
 * "IDemFlow wording" (visuals spec 42). Labels and value labels are trusted
 * text; the keys a caller looks up can be tenant data, so every lookup is an
 * own-property check. A setting or value missing here shows its technical
 * name or raw value: nothing is invented.
 */

import { canonical } from "@/lib/baselines/tenantDocumentation/pictureInputs";

/** Entra admin center wording for one setting; `values` keyed by canonical JSON of the value (strings: JSON.stringify). */
export interface SettingLabel {
  label: string;
  values?: Readonly<Record<string, string>>;
  combinations?: true;
}

/** Value-label key of a value: its canonical JSON. */
const key = (value: unknown): string => JSON.stringify(canonical(value));

/** An authentication method's Enable toggle (Graph `state`), shown as Yes/No like a boolean. */
const ENABLE: Readonly<Record<string, string>> = { [key("enabled")]: "Yes", [key("disabled")]: "No" };

/** The cross-tenant Access status options. */
const ACCESS_STATUS: Readonly<Record<string, string>> = { [key("allowed")]: "Allow access", [key("blocked")]: "Block access" };

/**
 * Labels of the B2B collaboration and B2B direct connect defaults, named the
 * way the admin center's Default settings tabs name them (Inbound access:
 * "External users and groups", "Applications"; Outbound access: "Users and
 * groups", "External applications"; each with "Access status" and "Applies to").
 */
function crossTenantAccessLabels(): Record<string, SettingLabel> {
  const labels: Record<string, SettingLabel> = {};
  const features = [
    ["b2bCollaboration", "B2B collaboration"],
    ["b2bDirectConnect", "B2B direct connect"],
  ] as const;
  for (const [feature, featureLabel] of features) {
    for (const direction of ["Inbound", "Outbound"] as const) {
      const prefix = `${direction} access, ${featureLabel}`;
      const users = direction === "Inbound" ? "External users and groups" : "Users and groups";
      const apps = direction === "Inbound" ? "Applications" : "External applications";
      // The admin center names the outbound "all users" option "All <your organization> users";
      // the organization's name is not known here, so "this tenant" stands in (IDemFlow wording).
      const allUsers = direction === "Inbound" ? "All external users and groups" : "All users in this tenant";
      const allApps = direction === "Inbound" ? "All applications" : "All external applications";
      const base = `${feature}${direction}`;
      labels[`${base}.usersAndGroups.accessType`] = { label: `${prefix}, ${users}: Access status`, values: ACCESS_STATUS };
      labels[`${base}.usersAndGroups.targets`] = {
        label: `${prefix}, ${users}: Applies to`,
        values: { [key([{ target: "AllUsers", targetType: "user" }])]: allUsers },
      };
      labels[`${base}.applications.accessType`] = { label: `${prefix}, ${apps}: Access status`, values: ACCESS_STATUS };
      labels[`${base}.applications.targets`] = {
        label: `${prefix}, ${apps}: Applies to`,
        values: { [key([{ target: "AllApplications", targetType: "application" }])]: allApps },
      };
    }
  }
  return labels;
}

/** An application policy's Status switch in the admin center (Graph `state`). */
const STATUS: Readonly<Record<string, string>> = { [key("enabled")]: "On", [key("disabled")]: "Off", [key("audit")]: "Audit only" };

/**
 * Labels of the tenant default app management policy, named as the admin
 * center's Enterprise apps › Application policies list names each policy.
 * The credential collections hold several of those policies at once, so
 * they carry IDemFlow wording.
 */
function appManagementPolicyLabels(): Record<string, SettingLabel> {
  const labels: Record<string, SettingLabel> = { isEnabled: { label: "Application policies enforced (IDemFlow wording)" } };
  for (const [side, objects] of [
    ["applicationRestrictions", "applications"],
    ["servicePrincipalRestrictions", "service principals"],
  ] as const) {
    labels[`${side}.passwordCredentials`] = { label: `Password and secret policies for ${objects} (IDemFlow wording)` };
    labels[`${side}.keyCredentials`] = { label: `Certificate policies for ${objects} (IDemFlow wording)` };
  }
  const named: Array<[string, string]> = [
    ["applicationRestrictions.audiences.azureAdMultipleOrgs", "Block multitenant applications"],
    ["applicationRestrictions.audiences.personalMicrosoftAccount", "Block consumer account applications"],
    ["applicationRestrictions.identifierUris.nonDefaultUriAddition", "Block custom identifier URIs"],
    ["applicationRestrictions.identifierUris.uriAdditionWithoutUniqueTenantIdentifier", "Block identifier URIs without unique tenant identifier"],
    ["servicePrincipalRestrictions.credentials.foreignServicePrincipalCredentialAddition", "Block addition of credentials to foreign service principals"],
    ["servicePrincipalRestrictions.credentials.credentialAddition", "Block addition of credentials to service principals"],
  ];
  for (const [path, label] of named) labels[`${path}.state`] = { label: `${label}: Status`, values: STATUS };
  labels["servicePrincipalRestrictions.credentials.credentialAddition.excludePasswordCredentials"] = {
    label: "Block addition of credentials to service principals: passwords exempt (IDemFlow wording)",
  };
  labels["servicePrincipalRestrictions.credentials.credentialAddition.excludeKeyCredentials"] = {
    label: "Block addition of credentials to service principals: certificates exempt (IDemFlow wording)",
  };
  return labels;
}

/** Keyed by the catalog resourceType, then the dotted property path enumerateDesiredLeaves gives. */
export const SETTING_LABELS: Readonly<Record<string, Readonly<Record<string, SettingLabel>>>> = {
  "microsoft.entra.authorizationPolicy": {
    // IDemFlow wording: the admin center does not show it (Graph: disables MSOnline PowerShell).
    blockMsolPowerShell: { label: "Block the legacy MSOnline PowerShell module" },
    allowInvitesFrom: {
      label: "Guest invite settings",
      values: {
        [key("everyone")]: "Anyone in the organization can invite guest users including guests and non-admins (most inclusive)",
        [key("adminsGuestInvitersAndAllMembers")]:
          "Member users and users assigned to specific admin roles can invite guest users including guests with member permissions",
        [key("adminsAndGuestInviters")]: "Only users assigned to specific admin roles can invite guest users",
        [key("none")]: "No one in the organization can invite guest users including admins (most restrictive)",
      },
    },
    guestUserRoleId: {
      label: "Guest user access restrictions",
      values: {
        [key("a0b1b346-4d3e-4e8b-98f8-753987be4970")]: "Guest users have the same access as members (most inclusive)",
        [key("10dae51f-b6af-4016-8d66-8c2a99b929b3")]:
          "Guest users have limited access to properties and memberships of directory objects",
        [key("2af84b1e-32c8-42b7-82bc-daa82404023b")]:
          "Guest user access is restricted to properties and memberships of their own directory objects (most restrictive)",
      },
    },
    // IDemFlow wording: the admin center does not show it (Graph: "can join the tenant by email validation").
    allowEmailVerifiedUsersToJoinOrganization: { label: "Users can join the tenant by email validation" },
    allowUserConsentForRiskyApps: {
      label: "Users can consent to risky apps (IDemFlow wording)",
      // Graph answers null while the setting was never set (catalog: nullMeans).
      values: { [key(null)]: "No (default)" },
    },
    allowedToUseSSPR: { label: "Administrators can reset their own password (IDemFlow wording)" },
    "defaultUserRolePermissions.allowedToCreateApps": { label: "Users can register applications" },
    // The admin center's switch has the opposite sense of the property (visuals spec 42).
    "defaultUserRolePermissions.allowedToCreateTenants": {
      label: "Restrict non-admin users from creating tenants",
      values: { [key(true)]: "No", [key(false)]: "Yes" },
    },
    "defaultUserRolePermissions.allowedToCreateSecurityGroups": {
      label: "Users can create security groups in Azure portals, API or PowerShell",
    },
  },
  "microsoft.entra.authenticationMethodPolicyFido2": {
    state: { label: "Passkey (FIDO2): Enable", values: ENABLE },
    isAttestationEnforced: { label: "Passkey (FIDO2): Enforce attestation" },
    isSelfServiceRegistrationAllowed: { label: "Passkey (FIDO2): Allow self-service set up" },
  },
  "microsoft.entra.authenticationMethodPolicyAuthenticator": {
    state: { label: "Microsoft Authenticator: Enable", values: ENABLE },
    isSoftwareOathEnabled: { label: "Microsoft Authenticator: Allow use of Microsoft Authenticator OTP" },
  },
  "microsoft.entra.authenticationMethodPolicyTemporary": {
    state: { label: "Temporary Access Pass: Enable", values: ENABLE },
    isUsableOnce: { label: "Temporary Access Pass: One-time use" },
    // The admin center's "Minimum lifetime" / "Maximum lifetime"; the unit is added because the value shows in minutes (visuals spec 42).
    minimumLifetimeInMinutes: { label: "Temporary Access Pass: Minimum lifetime (minutes)" },
    maximumLifetimeInMinutes: { label: "Temporary Access Pass: Maximum lifetime (minutes)" },
  },
  "microsoft.entra.authenticationMethodPolicyPassword": {
    allowPasswordChangeAfterSecureSignIn: { label: "Password: Change without the current password after a strong sign-in" },
  },
  "microsoft.entra.reportSuspiciousActivity": {
    "reportSuspiciousActivitySettings.state": {
      label: "Report suspicious activity: State",
      values: { [key("enabled")]: "Enabled", [key("disabled")]: "Disabled", [key("default")]: "Microsoft managed" },
    },
    "reportSuspiciousActivitySettings.includeTarget.id": {
      label: "Report suspicious activity: Target",
      values: { [key("all_users")]: "All users" },
    },
  },
  "microsoft.entra.passwordRuleSettings": {
    LockoutThreshold: { label: "Password protection: Lockout threshold" },
    LockoutDurationInSeconds: { label: "Password protection: Lockout duration in seconds" },
  },
  "microsoft.entra.groupUnifiedSettings": {
    AllowGuestsToBeGroupOwner: { label: "Guests can own Microsoft 365 groups (IDemFlow wording)" },
  },
  "microsoft.entra.authenticationMethodPolicySms": {
    state: { label: "SMS: Enable", values: ENABLE },
  },
  "microsoft.entra.authenticationMethodPolicyVoice": {
    state: { label: "Voice call: Enable", values: ENABLE },
  },
  "microsoft.entra.authenticationMethodPolicyEmail": {
    state: { label: "Email OTP: Enable", values: ENABLE },
  },
  "microsoft.entra.authenticationStrengthPolicy": {
    displayName: { label: "Name" },
    // Microsoft Learn's name for the list ("Authentication method combination").
    allowedCombinations: { label: "Authentication method combinations", combinations: true },
  },
  "microsoft.entra.crossTenantAccessPolicyConfigurationDefault": {
    "inboundTrust.isMfaAccepted": { label: "Inbound access, Trust settings: Trust multifactor authentication from Microsoft Entra tenants" },
    "inboundTrust.isCompliantDeviceAccepted": { label: "Inbound access, Trust settings: Trust compliant devices" },
    "inboundTrust.isHybridAzureADJoinedDeviceAccepted": {
      label: "Inbound access, Trust settings: Trust Microsoft Entra hybrid joined devices",
    },
    ...crossTenantAccessLabels(),
  },
  "microsoft.entra.tenantAppManagementPolicy": appManagementPolicyLabels(),
  "microsoft.entra.userConsentSetting": {
    "defaultUserRolePermissions.permissionGrantPoliciesAssigned": { label: "User consent for applications: allowed consent policies (IDemFlow wording)" },
  },
  "microsoft.entra.adminConsentRequestPolicy": {
    isEnabled: { label: "Users can request admin consent to apps they are unable to consent to" },
    notifyReviewers: { label: "Selected users will receive email notifications for requests" },
    remindersEnabled: { label: "Selected users will receive request expiration reminders" },
  },
};

/** Own-property check (the project's ES2020 lib lacks hasOwn): "toString" must not resolve to a prototype member. */
const own = (obj: object, k: string): boolean => Object.prototype.hasOwnProperty.call(obj, k);

/** The label entry of a setting, or undefined; both keys may be tenant data, so own properties only. */
function lookup(resourceType: string, path: string): SettingLabel | undefined {
  if (!own(SETTING_LABELS, resourceType)) return undefined;
  const byPath = SETTING_LABELS[resourceType];
  return own(byPath, path) ? byPath[path] : undefined;
}

/** The admin center label of a setting, or undefined (the caller shows the path). */
export function settingLabel(resourceType: string, path: string): string | undefined {
  return lookup(resourceType, path)?.label;
}

/**
 * Display text of a value of a LABELLED setting, else undefined (caller shows the raw value).
 * A value in `values` → its label (wins over the boolean rule, visuals spec 42); boolean → "Yes"/"No"
 * (visuals spec 7); `combinations` → each entry via authMethodCombinationLabel, sorted, joined "; ";
 * anything else → undefined.
 */
export function settingValueLabel(resourceType: string, path: string, value: unknown): string | undefined {
  const setting = lookup(resourceType, path);
  if (!setting) return undefined;
  if (setting.combinations && Array.isArray(value)) {
    return value
      .map((c) => authMethodCombinationLabel(String(c)))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .join("; ");
  }
  const valueKey = key(value);
  if (setting.values && valueKey !== undefined && own(setting.values, valueKey)) return setting.values[valueKey];
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return undefined;
}

/**
 * Microsoft's method names (port of the Conditional Access visualizer's AUTH_METHODS),
 * as Microsoft Learn names the methods of authentication strength combinations.
 */
export const AUTH_METHOD_NAMES: ReadonlyMap<string, string> = new Map([
  ["password", "Password"],
  ["voice", "Voice call"],
  ["hardwareOath", "Hardware OATH token"],
  ["softwareOath", "Software OATH token"],
  ["sms", "SMS"],
  ["fido2", "Passkeys (FIDO2)"],
  ["windowsHelloForBusiness", "Windows Hello for Business or platform credential"],
  ["microsoftAuthenticatorPush", "Microsoft Authenticator (push notification)"],
  ["deviceBasedPush", "Microsoft Authenticator (phone sign-in)"],
  ["temporaryAccessPassOneTime", "Temporary Access Pass (one-time use)"],
  ["temporaryAccessPassMultiUse", "Temporary Access Pass (multiple use)"],
  ["email", "Email one-time passcode"],
  ["x509CertificateSingleFactor", "Certificate-based authentication (single-factor)"],
  ["x509CertificateMultiFactor", "Certificate-based authentication (multifactor)"],
  ["federatedSingleFactor", "Federated single-factor"],
  ["federatedMultiFactor", "Federated multifactor"],
  ["qrCodePin", "QR code"],
]);

/** "fido2" → "Passkeys (FIDO2)"; "microsoftAuthenticatorPush,password" → "Microsoft Authenticator (push notification) + Password"; unknown parts stay raw. */
export function authMethodCombinationLabel(combination: string): string {
  return combination
    .split(",")
    .map((m) => AUTH_METHOD_NAMES.get(m.trim()) ?? m.trim())
    .join(" + ");
}
