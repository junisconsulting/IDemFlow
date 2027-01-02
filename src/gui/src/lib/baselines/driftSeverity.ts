/**
 * Drift severity classification.
 *
 * Microsoft Graph reports the raw values; the question "is THIS drift
 * critical?" is left to us. This module overlays an opinionated severity
 * model rooted in the project's tiering philosophy:
 *
 *   - critical = directly weakens a T0 control (CA bypass, MFA disabled,
 *                tenant-wide app creation re-enabled, FIDO2 attestation off)
 *   - high     = weakens a T1/T2 control or removes a guardrail
 *   - medium   = changes a security-relevant attribute without obvious
 *                weakening (could be intentional; review)
 *   - low      = cosmetic / metadata change (display name, description)
 *
 * The model is deliberately simple: a flat lookup table over (resourceType,
 * propertyName) plus fallbacks. Each entry includes a tier impact label
 * so the UI can show "T0 critical" instead of just "critical". Lookup
 * order: exact path → nearest ancestor path with a rule of its own →
 * resource-type wildcard → medium / unscored.
 *
 * IDemFlow's own verifier feeds this classifier with Graph-API-style
 * property paths (e.g. `defaultUserRolePermissions.allowedToCreateApps`)
 * against the `postureCatalog` resource types. Lookup is case-insensitive
 * — keys are written lowercase and lookups normalize via `toLowerCase()`.
 *
 * Add new rules conservatively. Over-classifying as critical erodes the
 * signal that exists today.
 */

import type {
  DriftSeverity,
  DriftedProperty,
  TierImpact,
} from "@/types/baselines";

/** Resource types are normalized to lowercase before rule lookup */
function normalizeType(resourceType: string): string {
  return resourceType.toLowerCase();
}

/** Property names are case-insensitive in rule lookup */
function normalizeProp(propertyName: string): string {
  return propertyName.toLowerCase();
}

interface DriftRule {
  severity: DriftSeverity;
  tier: TierImpact;
  /** Human-readable rationale, surfaced as a tooltip in the UI */
  rationale: string;
}

/**
 * Empirical rule table. Keys are `${resourceType.toLowerCase()}::${property.toLowerCase()}`.
 * If a property isn't listed, its nearest listed ancestor path applies,
 * then the resource-type fallback (`*`). If none matches, we fall back
 * to "medium / unscored".
 */
const DRIFT_RULES: Record<string, DriftRule> = {
  // ── Authorization Policy — guardrails that protect the whole tenant ─
  // Without these three the ancestor fallback would land on
  // `defaultuserrolepermissions` below (high / T0) and under-rate app and
  // tenant creation, which are critical.
  "microsoft.entra.authorizationpolicy::defaultuserrolepermissions.allowedtocreateapps": {
    severity: "critical",
    tier: "T0",
    rationale: "Default users can now register applications — historic source of consent-grant attacks.",
  },
  "microsoft.entra.authorizationpolicy::defaultuserrolepermissions.allowedtocreatesecuritygroups": {
    severity: "high",
    tier: "T1",
    rationale: "Default users can now create security groups — affects naming-convention enforcement.",
  },
  "microsoft.entra.authorizationpolicy::defaultuserrolepermissions.allowedtocreatetenants": {
    severity: "critical",
    tier: "T0",
    rationale: "Default users can now create new tenants — opens tenant-sprawl risk.",
  },
  "microsoft.entra.authorizationpolicy::allowinvitesfrom": {
    severity: "high",
    tier: "T1",
    rationale: "Guest invitation policy changed — affects external collaboration surface.",
  },
  "microsoft.entra.authorizationpolicy::blockmsolpowershell": {
    severity: "critical",
    tier: "T0",
    rationale: "MSOL PowerShell block was lifted — re-enables a deprecated path with weaker auditing.",
  },
  // The whole nested object. Reached when our diff engine finds the live
  // sub-object missing and reports the parent path, and by the ancestor
  // fallback for any child path without a rule of its own.
  "microsoft.entra.authorizationpolicy::defaultuserrolepermissions": {
    severity: "high",
    tier: "T0",
    rationale: "Default user role permissions (app/group/tenant creation, directory read) changed — every tenant member is affected.",
  },
  "microsoft.entra.authorizationpolicy::allowemailverifieduserstojoinorganization": {
    severity: "critical",
    tier: "T0",
    rationale: "Email-verified self-service join was enabled — anyone with a corporate-shaped email can create an account in the tenant.",
  },
  "microsoft.entra.authorizationpolicy::allowedtosignupemailbasedsubscriptions": {
    severity: "high",
    tier: "T1",
    rationale: "Self-service email-based subscription sign-up changed — affects who can introduce trial subscriptions.",
  },
  "microsoft.entra.authorizationpolicy::permissiongrantpolicyidsassignedtodefaultuserrole": {
    severity: "critical",
    tier: "T0",
    rationale: "Which app-consent permission policies default users can apply changed — the central T0 control against OAuth consent-grant attacks.",
  },
  "microsoft.entra.authorizationpolicy::guestuserroleid": {
    severity: "high",
    tier: "T1",
    rationale: "Guest user role changed — affects what guests can read in the directory.",
  },
  "microsoft.entra.authorizationpolicy::allowuserconsentforriskyapps": {
    severity: "high",
    tier: "T1",
    rationale: "Users may consent to apps that Microsoft rates as risky — an open path for consent phishing.",
  },
  "microsoft.entra.authorizationpolicy::allowedtousesspr": {
    severity: "high",
    tier: "T0",
    rationale: "Administrators can reset their own password — whoever controls their reset methods can set a new password for an admin account.",
  },

  // ── FIDO2 — enforcement settings are core to phishing resistance ────
  "microsoft.entra.authenticationmethodpolicyfido2::isattestationenforced": {
    severity: "critical",
    tier: "T0",
    rationale: "FIDO2 attestation enforcement was disabled — allows non-attested security keys.",
  },
  "microsoft.entra.authenticationmethodpolicyfido2::keyrestrictions": {
    severity: "high",
    tier: "T0",
    rationale: "AAGUID restrictions on FIDO2 keys changed.",
  },
  "microsoft.entra.authenticationmethodpolicyfido2::state": {
    severity: "high",
    tier: "T0",
    rationale: "FIDO2 enabled / disabled at the tenant level.",
  },
  "microsoft.entra.authenticationmethodpolicyfido2::isselfserviceregistrationallowed": {
    severity: "medium",
    tier: "T1",
    rationale: "Whether users may register FIDO2 security keys themselves changed.",
  },

  // ── Authenticator — number matching and feature flags ──────────────
  "microsoft.entra.authenticationmethodpolicyauthenticator::state": {
    severity: "high",
    tier: "T0",
    rationale: "Microsoft Authenticator state changed at the tenant level.",
  },
  "microsoft.entra.authenticationmethodpolicyauthenticator::featuresettings": {
    severity: "high",
    tier: "T1",
    rationale: "Authenticator feature settings (number matching, location info) changed.",
  },
  "microsoft.entra.authenticationmethodpolicyauthenticator::issoftwareoathenabled": {
    severity: "medium",
    tier: "T1",
    rationale: "Software OATH tokens in Microsoft Authenticator enabled / disabled — a one-time code is not phishing-resistant.",
  },

  // ── TAP — bound that limits exposure window of bypass codes ────────
  "microsoft.entra.authenticationmethodpolicytemporary::maximumlifetimeinminutes": {
    severity: "high",
    tier: "T1",
    rationale: "Temporary Access Pass maximum lifetime changed — impacts time-window for bypass codes.",
  },
  "microsoft.entra.authenticationmethodpolicytemporary::isusableonce": {
    severity: "high",
    tier: "T1",
    rationale: "TAP single-use enforcement changed.",
  },
  "microsoft.entra.authenticationmethodpolicytemporary::state": {
    severity: "high",
    tier: "T1",
    rationale: "TAP enabled / disabled at the tenant level.",
  },
  "microsoft.entra.authenticationmethodpolicytemporary::minimumlifetimeinminutes": {
    severity: "medium",
    tier: "T1",
    rationale: "Temporary Access Pass minimum lifetime changed.",
  },

  // ── Password — change without the current password after a strong sign-in ──
  "microsoft.entra.authenticationmethodpolicypassword::allowpasswordchangeaftersecuresignin": {
    severity: "medium",
    tier: "T1",
    rationale: "Password change after a strong sign-in changed — off, users need the current password or a reset again.",
  },

  // ── Report suspicious activity — users report MFA prompts they did not start ──
  "microsoft.entra.reportsuspiciousactivity::reportsuspiciousactivitysettings": {
    severity: "medium",
    tier: "T1",
    rationale: "Not every user can report a suspicious MFA prompt — an attack with a stolen password is noticed later.",
  },

  // ── Password protection — smart lockout against password guessing ───
  "microsoft.entra.passwordrulesettings::lockoutthreshold": {
    severity: "medium",
    tier: "T1",
    rationale: "Smart lockout allows more failed sign-ins than the baseline — an attacker gets more password guesses per lockout.",
  },
  "microsoft.entra.passwordrulesettings::lockoutdurationinseconds": {
    severity: "medium",
    tier: "T1",
    rationale: "Smart lockout is shorter than the baseline — an attacker can go on guessing passwords sooner.",
  },

  // ── SMS / Voice / Email OTP — weak auth methods, enabling = regression ─────────
  "microsoft.entra.authenticationmethodpolicysms::state": {
    severity: "medium",
    tier: "T1",
    rationale: "SMS authentication state changed. Re-enabling SMS reintroduces a known-weak factor.",
  },
  "microsoft.entra.authenticationmethodpolicyvoice::state": {
    severity: "medium",
    tier: "T1",
    rationale: "Voice authentication state changed.",
  },
  "microsoft.entra.authenticationmethodpolicyemail::state": {
    severity: "medium",
    tier: "T1",
    rationale: "Email one-time passcode state changed.",
  },

  // ── Cross-tenant access — controls B2B trust evaluation ────────────
  "microsoft.entra.crosstenantaccesspolicyconfigurationdefault::b2bcollaborationinbound": {
    severity: "high",
    tier: "T1",
    rationale: "Default inbound B2B collaboration policy changed — affects all unconfigured partners.",
  },
  "microsoft.entra.crosstenantaccesspolicyconfigurationdefault::b2bcollaborationoutbound": {
    severity: "high",
    tier: "T1",
    rationale: "Default outbound B2B collaboration policy changed.",
  },
  "microsoft.entra.crosstenantaccesspolicyconfigurationdefault::b2bdirectconnectinbound": {
    severity: "high",
    tier: "T1",
    rationale: "Default inbound B2B direct connect policy changed — affects all unconfigured partners.",
  },
  "microsoft.entra.crosstenantaccesspolicyconfigurationdefault::b2bdirectconnectoutbound": {
    severity: "high",
    tier: "T1",
    rationale: "Default outbound B2B direct connect policy changed.",
  },
  "microsoft.entra.crosstenantaccesspolicyconfigurationdefault::inboundtrust": {
    severity: "high",
    tier: "T1",
    rationale: "Inbound trust (MFA / compliant device) for cross-tenant access changed.",
  },

  // ── Guests as owners of Microsoft 365 groups ───────────────────────
  "microsoft.entra.groupunifiedsettings::allowgueststobegroupowner": {
    severity: "medium",
    tier: "T1",
    rationale: "Guests can own Microsoft 365 groups — somebody outside the organization decides who is a member.",
  },

  // ── Resource-type fallbacks ────────────────────────────────────────
  // The CA governance checks each get their own resourceType so they can
  // carry different severities. Their propertyName is a policy name, not
  // a Graph path, so only the wildcard can ever match — one severity per
  // check is the ceiling, which is exactly why they are separate
  // resources rather than one.
  "microsoft.entra.cabreakglass::*": {
    severity: "critical",
    tier: "T0",
    rationale:
      "A Conditional Access policy does not exclude a declared break-glass account. Break-glass accounts exist so somebody can still sign in when CA goes wrong — a single policy that omits one can lock every admin out of the tenant.",
  },
  "microsoft.entra.casnapshot::*": {
    severity: "high",
    tier: "T0",
    rationale:
      "The live Conditional Access policies diverge from the snapshot the admin approved. Read the finding: a policy present in the tenant but absent from the snapshot is an unreviewed change to the tenant's primary T0 enforcement layer.",
  },
  "microsoft.entra.canaming::*": {
    severity: "medium",
    tier: "T0",
    rationale:
      "A policy name deviates from the tenant's naming convention. Read the finding: a name that merely has a bad segment is cosmetic, but a name promising a control the policy does not carry misleads every admin who reads the policy list.",
  },
  "microsoft.entra.authorizationpolicy::*": {
    severity: "medium",
    tier: "T1",
    rationale: "Tenant authorization policy property changed.",
  },
  // ── PIM tier compliance (aggregate verifier) ────────────────────────
  // The verifier emits drifts with propertyName shaped as
  // `<tier>.<check-id>` (e.g. `t0.mfa-on-activation`). DRIFT_RULES only
  // supports exact match or `::*` wildcard, so we use the wildcard with
  // a high default — finer per-tier severity differentiation is a
  // Phase-3 polish (would need an ad-hoc tier-prefix branch in
  // classifyProperty). The dedicated /tiering/pim page already surfaces
  // tier-specific impact in its own UI.
  "microsoft.entra.pimtiercompliance::*": {
    severity: "high",
    tier: "T0",
    rationale:
      "PIM constraint violated. The propertyName prefix (t0/t1/t2) indicates which tier; remediate on /tiering/pim where per-role context is shown.",
  },

  // ── Authentication strength — combined-method requirement consumed by CA ─
  "microsoft.entra.authenticationstrengthpolicy::allowedcombinations": {
    severity: "critical",
    tier: "T0",
    rationale: "Allowed authentication combinations changed — directly weakens or strengthens the strength enforced by Conditional Access.",
  },
  "microsoft.entra.authenticationstrengthpolicy::policytype": {
    severity: "high",
    tier: "T0",
    rationale: "Authentication strength policy type (built-in vs custom) changed.",
  },
  "microsoft.entra.authenticationstrengthpolicy::*": {
    severity: "high",
    tier: "T0",
    rationale: "Authentication strength policy property changed.",
  },

  // ── Application policies (ADR 0023) — T1: a weaker rule opens the way for
  // the next secret or consent-phishing app, it takes over nothing itself ─
  "microsoft.entra.tenantappmanagementpolicy::isenabled": {
    severity: "medium",
    tier: "T1",
    rationale: "The default app management policy was switched off — none of its restrictions applies to new credentials or apps.",
  },
  "microsoft.entra.tenantappmanagementpolicy::applicationrestrictions": {
    severity: "medium",
    tier: "T1",
    rationale: "An app registration restriction (credentials, audiences, identifier URIs) is missing, weaker or not enforced for every app.",
  },
  "microsoft.entra.tenantappmanagementpolicy::serviceprincipalrestrictions": {
    severity: "medium",
    tier: "T1",
    rationale: "A service principal credential restriction is missing, weaker or not enforced for every service principal.",
  },
  "microsoft.entra.userconsentsetting::defaultuserrolepermissions": {
    severity: "medium",
    tier: "T1",
    rationale: "Users may consent to apps under a policy the posture does not allow.",
  },
  "microsoft.entra.userconsentsetting::defaultuserrolepermissions.permissiongrantpoliciesassigned[microsoft-user-default-legacy]": {
    severity: "high",
    tier: "T1",
    rationale: "Users may consent to any app for any permission that needs no admin — the open door for consent phishing.",
  },
  "microsoft.entra.adminconsentrequestpolicy::isenabled": {
    severity: "medium",
    tier: "T1",
    rationale: "Users cannot request admin consent for an app — requests arrive outside the workflow or not at all.",
  },
  "microsoft.entra.adminconsentrequestpolicy::notifyreviewers": {
    severity: "medium",
    tier: "T1",
    rationale: "Reviewers get no mail about a new admin consent request — it can expire unseen.",
  },
  "microsoft.entra.adminconsentrequestpolicy::remindersenabled": {
    severity: "low",
    tier: "T1",
    rationale: "Reviewers get no reminder before an admin consent request expires.",
  },
};

/**
 * Display-name only changes always demote to "low" regardless of resource —
 * a renamed object is rarely a security event by itself.
 */
const COSMETIC_PROPERTY_NAMES = new Set([
  "displayname",
  "description",
  "name",
]);

/** Tier ranking used to compare which severity wins on a multi-property drift */
const SEVERITY_RANK: Record<DriftSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

/**
 * Classify a single drifted property. Used by classifyDrift to roll up
 * the worst severity across a drift's properties.
 */
function classifyProperty(
  resourceType: string,
  prop: DriftedProperty,
): { severity: DriftSeverity; tier: TierImpact; rationale: string } {
  const rt = normalizeType(resourceType);
  const pn = normalizeProp(prop.propertyName);

  // Cosmetic-only changes are always low, regardless of resource
  if (COSMETIC_PROPERTY_NAMES.has(pn)) {
    return {
      severity: "low",
      tier: "unscored",
      rationale: "Display-name / description change.",
    };
  }

  // Exact (resource, property) match
  const exact = DRIFT_RULES[`${rt}::${pn}`];
  if (exact) return exact;

  // Nearest ancestor with a rule of its own. Our diff engine reports
  // nested Graph paths (`inboundTrust.isMfaAccepted`), while most rules
  // are written against the parent object (`inboundtrust`). The cosmetic
  // check above stays full-path on purpose: a nested `displayName` is not
  // necessarily cosmetic.
  for (let cut = pn.lastIndexOf("."); cut > 0; cut = pn.lastIndexOf(".", cut - 1)) {
    const ancestor = DRIFT_RULES[`${rt}::${pn.slice(0, cut)}`];
    if (ancestor) return ancestor;
  }

  // Resource-type fallback
  const wildcard = DRIFT_RULES[`${rt}::*`];
  if (wildcard) return wildcard;

  // Default: medium / unscored
  return {
    severity: "medium",
    tier: "unscored",
    rationale:
      "Drift detected on a resource type without a specific severity rule.",
  };
}

/**
 * Roll up classification across all drifted properties of a resource.
 * The resource inherits the highest severity of any of its properties.
 * The tier impact follows the property that produced that highest
 * severity.
 */
export function classifyDrift(
  resourceType: string,
  driftedProperties: DriftedProperty[],
): {
  severity: DriftSeverity;
  tier: TierImpact;
  rationale: string;
} {
  if (driftedProperties.length === 0) {
    return {
      severity: "low",
      tier: "unscored",
      rationale: "Drift recorded without property-level details.",
    };
  }

  let winner = classifyProperty(resourceType, driftedProperties[0]);
  for (let i = 1; i < driftedProperties.length; i++) {
    const candidate = classifyProperty(resourceType, driftedProperties[i]);
    if (SEVERITY_RANK[candidate.severity] > SEVERITY_RANK[winner.severity]) {
      winner = candidate;
    }
  }
  return winner;
}

/** Numeric severity rank, exported for callers that want to sort their own collections */
export function severityRank(severity: DriftSeverity): number {
  return SEVERITY_RANK[severity];
}
