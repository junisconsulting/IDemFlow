/**
 * PIM tier-compliance helper — shared between the per-tier compliance
 * card on /tiering/pim and the aggregate-tier-compliance verifier in the
 * baseline engine.
 *
 * Which roles a tier holds comes from the tier data (rolesForTier).
 *
 * Inputs:
 *   - tier:               which tier to evaluate (t0/t1/t2)
 *   - rolesInTier:        the Entra roles the tier data puts into that tier
 *   - policies:           the parsed PIM role-management policies fetched
 *                         from the tenant (see usePimPolicies)
 *   - targetConfig:       the PIM target for this tier (TIER_PIM_CONFIG)
 *   - enforcedContexts:   the authentication contexts an enabled CA policy
 *                         enforces (see enforcedAuthContexts), or null when
 *                         the CA policies could not be read
 *
 * Output:
 *   - tierPolicies:       the live PIM policies that apply to those roles
 *   - checks:             one entry per evaluated tier target
 *                         (max activation duration, MFA, justification,
 *                         approval, permanent-active) with pass/fail
 *   - failCount:          number of failed checks (= drift count for engine)
 *
 * The card formats checks for the eye; the engine maps them to
 * DriftedProperty entries.
 */

import { ENTRA_ROLES, type EntraRoleEntry } from "@/lib/tiering/roleTiering";
import type { Tier } from "@/lib/tiers";
import type { TierPimConfig } from "@/types/tierClassification";
import type { PimRolePolicy } from "@/types/pim";
import type { CaPolicy } from "@/types/conditionalAccess";

/** One evaluated tier target */
export interface PimPolicyCheck {
  /** Stable id used to derive the engine's propertyName (e.g. "max-activation-duration") */
  id: string;
  /** Human-readable label shown in the compliance card */
  parameter: string;
  /** Tier target rendered as text */
  expected: string;
  /** Live observation rendered as text */
  actual: string;
  pass: boolean;
}

export interface PimTierComplianceResult {
  tierPolicies: PimRolePolicy[];
  checks: PimPolicyCheck[];
  failCount: number;
}

/** The Entra roles the tier data puts into a tier. */
export function rolesForTier(tier: Tier): EntraRoleEntry[] {
  return ENTRA_ROLES.filter((role) => role.tier === tier);
}

/**
 * The authentication contexts that at least one enabled CA policy includes.
 * Report-only and disabled policies do not count: PIM would then let an
 * activation through without any requirement. Shared by the PIM page and
 * the baseline verifier so both judge a context the same way.
 */
export function enforcedAuthContexts(caPolicies: CaPolicy[]): Set<string> {
  return new Set(
    caPolicies
      .filter((p) => p.state === "enabled")
      .flatMap(
        (p) => p.conditions?.applications?.includeAuthenticationContextClassReferences ?? [],
      ),
  );
}

/**
 * Judge "MFA on activation" across a tier's policies. A role with an
 * authentication context passes only when an enabled CA policy enforces
 * it, even with MFA also set: which of the two PIM honours then is not
 * documented. A role without a context passes with MFA in its enablement
 * rules. Unknown CA state (null) never passes a role with a context.
 * Returns the failure reasons, empty on pass.
 */
function mfaFailures(
  tierPolicies: PimRolePolicy[],
  enforced: ReadonlySet<string> | null,
): string[] {
  let withoutMfa = false;
  let caUnknown = false;
  const unenforced = new Set<string>();
  for (const p of tierPolicies) {
    const ctx = p.activationAuthenticationContext;
    if (!ctx) {
      if (p.activationRequireMfa !== true) withoutMfa = true;
    } else if (enforced === null) caUnknown = true;
    else if (!enforced.has(ctx)) unenforced.add(ctx);
  }
  const reasons: string[] = [];
  if (withoutMfa) reasons.push("Not all roles require MFA");
  const ids = [...unenforced].sort();
  if (ids.length === 1) {
    reasons.push(`authentication context ${ids[0]} has no enabled Conditional Access policy`);
  } else if (ids.length > 1) {
    reasons.push(`authentication contexts ${ids.join(", ")} have no enabled Conditional Access policy`);
  }
  if (caUnknown) reasons.push("Conditional Access policies could not be read");
  return reasons;
}

/**
 * Evaluate the PIM constraints for a single tier and return the full
 * compliance breakdown. The constraint set is TIER_PIM_CONFIG's. A
 * policy belongs to the tier when its role is one of `rolesInTier`
 * (matched by role template id, case-insensitive).
 */
export function evaluatePimTierCompliance(
  tier: Tier,
  rolesInTier: readonly EntraRoleEntry[],
  policies: PimRolePolicy[],
  targetConfig: TierPimConfig,
  enforcedContexts: ReadonlySet<string> | null,
): PimTierComplianceResult {
  const roleIds = new Set(rolesInTier.map((r) => r.id.toLowerCase()));
  const tierPolicies = policies.filter((p) => roleIds.has(p.roleDefinitionId.toLowerCase()));

  const checks: PimPolicyCheck[] = [];

  if (tierPolicies.length === 0) {
    return {
      tierPolicies,
      checks,
      failCount: 0,
    };
  }

  // Max activation duration — worst-case across all roles in tier
  const maxDurations = tierPolicies
    .map((p) => p.activationMaxDurationHours)
    .filter((h): h is number => h !== undefined);
  if (maxDurations.length > 0) {
    const worstDuration = Math.max(...maxDurations);
    checks.push({
      id: "max-activation-duration",
      parameter: "Max activation duration",
      expected: `≤ ${targetConfig.maxActivationHours}h`,
      actual: `${worstDuration}h (worst)`,
      pass: worstDuration <= targetConfig.maxActivationHours,
    });
  }

  // MFA on activation — every role must require it, directly or through
  // an authentication context an enabled CA policy enforces
  const mfaReasons = mfaFailures(tierPolicies, enforcedContexts);
  checks.push({
    id: "mfa-on-activation",
    parameter: "MFA on activation",
    expected: targetConfig.mfaRequirement,
    actual: mfaReasons.length === 0 ? "Required" : mfaReasons.join("; "),
    pass: mfaReasons.length === 0,
  });

  // Justification required — only checked when the tier target expects it
  const allRequireJust = tierPolicies.every(
    (p) => p.activationRequireJustification === true,
  );
  checks.push({
    id: "justification-required",
    parameter: "Justification required",
    expected: targetConfig.justificationRequired ? "Yes" : "No",
    actual: allRequireJust ? "Yes" : "Not all roles",
    pass: !targetConfig.justificationRequired || allRequireJust,
  });

  // Approval — only checked when the tier target expects it
  if (targetConfig.approvalRequired) {
    const allRequireApproval = tierPolicies.every(
      (p) => p.activationRequireApproval === true,
    );
    checks.push({
      id: "approval-required",
      parameter: "Approval required",
      expected: targetConfig.approvalType,
      actual: allRequireApproval ? "Required" : "Not all roles",
      pass: allRequireApproval,
    });
  }

  // Permanent active assignments — never on T1, allowed only for Break
  // Glass on T0. T2 has its own DEV-Reader exception which the tier
  // targets express as a free-form string, so we treat T2 like T0:
  // any permanent-active counts as compliant only if the tier target
  // explicitly mentions an exception.
  const anyAllowPermanent = tierPolicies.some(
    (p) => p.activeAssignmentPermanentAllowed === true,
  );
  const permanentExceptionAllowed =
    targetConfig.permanentActiveAllowed.toLowerCase().includes("break glass") ||
    targetConfig.permanentActiveAllowed.toLowerCase().includes("dev-reader");
  checks.push({
    id: "permanent-active-allowed",
    parameter: "Permanent active allowed",
    expected: targetConfig.permanentActiveAllowed,
    actual: anyAllowPermanent ? "Yes (some roles)" : "No",
    pass: tier === "t1"
      ? !anyAllowPermanent
      : !anyAllowPermanent || permanentExceptionAllowed,
  });

  const failCount = checks.filter((c) => !c.pass).length;
  return { tierPolicies, checks, failCount };
}
