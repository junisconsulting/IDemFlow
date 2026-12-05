/**
 * PIM role-management-policy parsing — extracted from usePimPolicies so
 * the EamPim page hook AND the engine's aggregate-tier-compliance
 * verifier can share the same parse semantics.
 *
 * The Microsoft Graph response for `/policies/roleManagementPolicies`
 * carries activation/eligibility/assignment rules in a polymorphic
 * `rules` array (each item discriminates on `@odata.type`). The
 * engine's diff layer can't read that shape directly, so we parse
 * out the settings the tier targets check into a flat PimRolePolicy struct.
 */

import type { PimRolePolicy } from "@/types/pim";

/** ISO 8601 PT##H or P##D → hours */
function parseDurationHours(duration: string): number {
  const match = duration.match(/PT(\d+)H/);
  if (match) return parseInt(match[1], 10);
  const dayMatch = duration.match(/P(\d+)D/);
  if (dayMatch) return parseInt(dayMatch[1], 10) * 24;
  return 0;
}

/** ISO 8601 P##D or PT##H → days */
function parseDurationDays(duration: string): number {
  const dayMatch = duration.match(/P(\d+)D/);
  if (dayMatch) return parseInt(dayMatch[1], 10);
  const hourMatch = duration.match(/PT(\d+)H/);
  if (hourMatch) return Math.ceil(parseInt(hourMatch[1], 10) / 24);
  return 0;
}

/**
 * Parse the polymorphic `rules` array from one PIM role management
 * policy and return the flat properties the tier targets check. Properties not
 * present in the rules array stay undefined on the result so callers
 * can decide their own missing-data semantics.
 */
function parseRules(rules: unknown[]): Partial<PimRolePolicy> {
  const result: Partial<PimRolePolicy> = {};

  for (const rule of rules) {
    const r = rule as Record<string, unknown>;
    const ruleType = r["@odata.type"] as string | undefined;

    if (ruleType?.includes("ExpirationRule")) {
      const id = r.id as string;
      const maxDuration = r.maximumDuration as string | undefined;
      const isPermanent = r.isExpirationRequired === false;

      if (id === "Expiration_EndUser_Assignment") {
        if (maxDuration) {
          result.activationMaxDurationHours = parseDurationHours(maxDuration);
        }
      } else if (id === "Expiration_Admin_Eligibility") {
        if (maxDuration) {
          result.eligibleAssignmentMaxDurationDays = parseDurationDays(maxDuration);
        }
        result.eligibleAssignmentPermanentAllowed = isPermanent;
      } else if (id === "Expiration_Admin_Assignment") {
        if (maxDuration) {
          result.activeAssignmentMaxDurationDays = parseDurationDays(maxDuration);
        }
        result.activeAssignmentPermanentAllowed = isPermanent;
      }
    }

    // Graph types it unifiedRoleManagementPolicyEnablementRule (seen live 2026-11-09, B55).
    if (ruleType?.includes("EnablementRule")) {
      const id = r.id as string;
      const enabledRules = r.enabledRules as string[] | undefined;
      if (id === "Enablement_EndUser_Assignment" && enabledRules) {
        result.activationRequireMfa = enabledRules.includes("MultiFactorAuthentication");
        result.activationRequireJustification = enabledRules.includes("Justification");
        result.activationRequireTicket = enabledRules.includes("Ticketing");
      }
      if (id === "Enablement_Admin_Assignment" && enabledRules) {
        result.activeAssignmentRequireJustification = enabledRules.includes("Justification");
      }
    }

    if (
      ruleType?.includes("AuthenticationContextRule") &&
      r.id === "AuthenticationContext_EndUser_Assignment"
    ) {
      const claimValue = r.claimValue as string | null | undefined;
      result.activationAuthenticationContext =
        r.isEnabled === true && claimValue ? claimValue : null;
    }

    if (ruleType?.includes("ApprovalRule")) {
      const id = r.id as string;
      const setting = r.setting as Record<string, unknown> | undefined;
      if (id === "Approval_EndUser_Assignment" && setting) {
        result.activationRequireApproval = setting.isApprovalRequired === true;
      }
    }
  }

  return result;
}

/**
 * Extract the role definition ID from a policy ID.
 * Policy IDs follow the pattern `{scopeType}_{tenantId}_{roleDefinitionId}`,
 * so the trailing segment is the role template GUID.
 */
function extractRoleIdFromPolicyId(policyId: string): string {
  const parts = policyId.split("_");
  return parts.length >= 3 ? parts[parts.length - 1] : policyId;
}

/**
 * Build a full PimRolePolicy entry from a single Graph response row
 * (with rules already expanded). Used by both the consuming hook and
 * the engine verifier.
 */
export function buildPimRolePolicy(
  raw: Record<string, unknown>,
): PimRolePolicy {
  const rules = (raw.rules ?? []) as unknown[];
  const parsed = parseRules(rules);
  const policyId = raw.id as string;
  const scopeId = (raw.scopeId as string | undefined) ?? "/";
  return {
    id: policyId,
    roleDefinitionId:
      scopeId === "/"
        ? extractRoleIdFromPolicyId(policyId)
        : policyId,
    roleDisplayName: (raw.displayName as string | undefined) ?? undefined,
    scopeId,
    scopeType: (raw.scopeType as string | undefined) ?? "DirectoryRole",
    ...parsed,
  };
}
