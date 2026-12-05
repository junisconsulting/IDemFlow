/**
 * PIM aggregate-tier-compliance verifier.
 *
 * Used by the engine when a baseline resource declares
 * `kind: "aggregate-tier-compliance"` with `aggregateCheck.type === "pim-tier"`.
 * Which roles the tier holds comes from the tier data (`rolesForTier`). It
 * performs its own multi-fetch — PIM policies + CA policies (for
 * authentication contexts on activation) — then runs the shared
 * `evaluatePimTierCompliance` helper and converts the
 * pass/fail check list into the engine's standard DriftedProperty
 * shape so the rest of the verify result rendering works unchanged.
 *
 * Apply is intentionally not wired here. Aggregate resources skip the
 * apply pipeline (see useBaselineApply) and remediation lives on the
 * dedicated /tiering/pim page.
 */

import { CA_READ_SCOPES, PIM_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage, licenseRequiredOf } from "@/lib/errors";
import {
  buildPimRolePolicy,
} from "@/lib/eam/pimPolicyParser";
import {
  enforcedAuthContexts,
  evaluatePimTierCompliance,
  rolesForTier,
  type PimPolicyCheck,
} from "@/lib/eam/pimCompliance";
import { fetchAllPages } from "@/lib/graphHelpers";
import { getPimConfigForTier } from "@/config/tieringConfig";
import type { Tier } from "@/lib/tiers";
import type { useGraphFetch } from "@/hooks/useGraphFetch";
import type { CaPolicy } from "@/types/conditionalAccess";
import type { PimRolePolicy } from "@/types/pim";
import type {
  BaselineResource,
  BaselineResourceVerifyResult,
  DriftedProperty,
} from "@/types/baselines";

/**
 * Fetch all PIM role-management policies for tenant scope, raw as Graph
 * returns them — the config export shows these, the check parses them.
 */
async function fetchPimPolicies(
  graphFetch: ReturnType<typeof useGraphFetch>,
): Promise<Record<string, unknown>[]> {
  return fetchAllPages<Record<string, unknown>>(
    graphFetch,
    "/policies/roleManagementPolicies?$filter=scopeId eq '/' and scopeType eq 'Directory'&$expand=rules",
    PIM_READ_SCOPES,
  );
}

/**
 * The authentication contexts an enabled CA policy enforces. Read only
 * when some PIM policy carries a context, so tenants without one pay no
 * extra request. A failed read is not caught: it makes the whole check
 * an error (unknown), which the drift report carries forward, rather
 * than drift that would mail as a new finding.
 */
async function fetchEnforcedAuthContexts(
  graphFetch: ReturnType<typeof useGraphFetch>,
  policies: PimRolePolicy[],
): Promise<Set<string>> {
  if (!policies.some((p) => p.activationAuthenticationContext)) return new Set();
  const caPolicies = await fetchAllPages<CaPolicy>(
    graphFetch,
    "/identity/conditionalAccess/policies?$top=999",
    CA_READ_SCOPES,
  );
  return enforcedAuthContexts(caPolicies);
}

/**
 * Convert PIM compliance checks into the engine's DriftedProperty
 * shape. Each failed check becomes one drift entry with a synthetic
 * dotted property name `<tier>.<check-id>`. The expected/actual
 * strings flow through verbatim so the existing diff viewer can
 * display them.
 */
function checksToDrifts(
  tier: Tier,
  checks: PimPolicyCheck[],
): DriftedProperty[] {
  return checks
    .filter((c) => !c.pass)
    .map((c) => ({
      propertyName: `${tier}.${c.id}`,
      desiredValue: c.expected,
      currentValue: c.actual,
    }));
}

/**
 * Run the full PIM tier compliance evaluation for one baseline
 * resource. Returns a verify result in the same shape produced by
 * the singleton path so the engine can treat it uniformly.
 */
export async function verifyPimTierCompliance(
  graphFetch: ReturnType<typeof useGraphFetch>,
  resource: BaselineResource,
): Promise<BaselineResourceVerifyResult> {
  if (
    resource.kind !== "aggregate-tier-compliance" ||
    resource.aggregateCheck?.type !== "pim-tier"
  ) {
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage:
        "verifyPimTierCompliance called for a resource without aggregateCheck.type=pim-tier — fix the catalog entry.",
    };
  }
  const tier = resource.aggregateCheck.tier;
  const targetConfig = getPimConfigForTier(tier);
  if (!targetConfig) {
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage: `No PIM target for tier ${tier} — fix TIER_PIM_CONFIG.`,
    };
  }
  const rolesInTier = rolesForTier(tier);
  try {
    const rawPolicies = await fetchPimPolicies(graphFetch);
    const policies = rawPolicies.map(buildPimRolePolicy);
    const result = evaluatePimTierCompliance(
      tier,
      rolesInTier,
      policies,
      targetConfig,
      await fetchEnforcedAuthContexts(graphFetch, policies),
    );
    // The raw policies of exactly the roles this tier checked, joined back
    // by policy id so the export follows the check's own role mapping.
    const tierPolicyIds = new Set(result.tierPolicies.map((p) => p.id));
    const actual = rawPolicies.filter((p) => tierPolicyIds.has(p.id as string));

    if (result.tierPolicies.length === 0) {
      // No live PIM policies cover any role the tier data puts into
      // this tier. Either PIM isn't configured for those roles or the
      // data tiers none. Surface as `missing` so the UI distinguishes it
      // from "all checks pass".
      return {
        resource,
        status: "missing",
        driftedProperties: [],
        errorMessage:
          rolesInTier.length === 0
            ? `No Entra role is classified as ${tier.toUpperCase()}.`
            : `PIM is not configured for any of the ${rolesInTier.length} roles classified as ${tier.toUpperCase()}. Configure PIM via /tiering/pim.`,
        actual,
      };
    }

    if (result.failCount === 0) {
      return {
        resource,
        status: "matches",
        driftedProperties: [],
        actual,
      };
    }

    return {
      resource,
      status: "drifts",
      driftedProperties: checksToDrifts(tier, result.checks),
      actual,
    };
  } catch (err) {
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage: getErrorMessage(err),
      ...licenseRequiredOf(err),
    };
  }
}
