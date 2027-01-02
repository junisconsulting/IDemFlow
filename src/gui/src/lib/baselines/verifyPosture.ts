import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { GraphApiError, getErrorMessage, licenseRequiredOf } from "@/lib/errors";
import { LICENSE_READ_SCOPES } from "@/config/authConfig";
import { diffBaseline } from "@/lib/baselines/baselineDiff";
import { compareByRule } from "@/lib/baselines/appPolicyComparison";
import { GROUP_SETTINGS_REFUSED, watchedGroupSettings } from "@/lib/baselines/groupSettings";
import { verifyPimTierCompliance } from "@/lib/baselines/pimAggregateVerifier";
import { verifyCaGovernance } from "@/lib/baselines/caAggregateVerifier";
import type {
  BaselineCategory,
  BaselinePosture,
  BaselineResource,
  BaselineResourceVerifyResult,
  BaselineVerifyResult,
} from "@/types/baselines";

/** Service plan ids of Entra ID P1 (AAD_PREMIUM) and P2 (AAD_PREMIUM_P2); P2 includes P1. */
const PLANS_FOR: Record<"P1" | "P2", string[]> = {
  P1: ["41781fb2-bc02-4b7c-bd55-b576c07bb09d", "eec0eb4f-6444-4f95-aba0-50c24d67f998"],
  P2: ["eec0eb4f-6444-4f95-aba0-50c24d67f998"],
};

/** One entry of `/organization.assignedPlans`. */
interface AssignedPlan {
  servicePlanId?: string;
  capabilityStatus?: string;
}

/**
 * Whether the tenant's assigned plans hold the licence: an active plan
 * (`Enabled`, or `Warning` during the grace period) of that licence or a
 * higher one. No matching plan means no licence.
 */
export function plansHoldLicense(plans: AssignedPlan[], license: "P1" | "P2"): boolean {
  return plans.some(
    (p) =>
      PLANS_FOR[license].includes((p.servicePlanId ?? "").toLowerCase()) &&
      (p.capabilityStatus === "Enabled" || p.capabilityStatus === "Warning"),
  );
}

/** What the UI says about such a result. */
export function unavailableText(license: "P1" | "P2"): string {
  return license === "P1"
    ? "Not available — needs Microsoft Entra ID P1 or P2"
    : "Not available — needs Microsoft Entra ID P2";
}

/**
 * Read whether the tenant holds the licence a resource requires. Throws on
 * a failed read, which the caller reports as an ordinary read error.
 */
async function tenantHoldsLicense(graphFetch: GraphFetch, license: "P1" | "P2"): Promise<boolean> {
  // User.Read leaves assignedPlans null; Directory.Read.All returns them.
  const response = await graphFetch("/organization?$select=assignedPlans", { scopes: LICENSE_READ_SCOPES });
  const body = (await response.json()) as { value?: { assignedPlans?: AssignedPlan[] | null }[] };
  const plans = body.value?.[0]?.assignedPlans;
  // A projection Graph did not return is unread, not a tenant without plans.
  if (!Array.isArray(plans)) throw new Error("Could not read the tenant's licence plans.");
  return plansHoldLicense(plans, license);
}

/** The live body with each `null` of a `nullMeans` property replaced by its documented default. */
function withDefaults(payload: Record<string, unknown>, nullMeans: Record<string, unknown> = {}): Record<string, unknown> {
  const unset = Object.entries(nullMeans).filter(([property]) => payload[property] === null);
  return { ...payload, ...Object.fromEntries(unset) };
}

/**
 * Verify a single baseline resource against the live tenant state.
 *
 * Routes by `resource.kind`:
 *   - `singleton` (default): GET the endpoint and diff against `desired`,
 *     or compare by the resource's `comparison` rule when it names one.
 *   - `aggregate-tier-compliance`: the evaluator its `aggregateCheck` names.
 *
 * Outcomes:
 *   - `matches` — every declared property of `desired` matches the live state
 *   - `drifts`  — at least one property diverges (driftedProperties populated)
 *   - `missing` — resource not found (Graph 404)
 *   - `error`   — fetch / parse failure, mapped to a user-friendly errorMessage
 */
async function verifyResource(
  graphFetch: GraphFetch,
  resource: BaselineResource,
): Promise<BaselineResourceVerifyResult> {
  // Aggregate kinds short-circuit the standard GET-and-diff path —
  // they perform their own multi-fetch evaluation and produce a
  // synthetic verdict.
  if (resource.kind === "aggregate-tier-compliance") {
    // Captured as a plain string before the guards: once both are
    // exhausted the union narrows to `never`, and reading `.type` off
    // it for the error message would not compile.
    const declaredType: string = resource.aggregateCheck?.type ?? "<missing>";
    if (resource.aggregateCheck?.type === "pim-tier") {
      return verifyPimTierCompliance(graphFetch, resource);
    }
    if (resource.aggregateCheck?.type === "ca-governance") {
      return verifyCaGovernance(graphFetch, resource);
    }
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage: `Unknown aggregateCheck.type="${declaredType}" — fix the catalog entry.`,
    };
  }

  if (resource.requiresLicense) {
    let licensed: boolean;
    try {
      licensed = await tenantHoldsLicense(graphFetch, resource.requiresLicense);
    } catch (err) {
      // An unread licence is never "not available": an ordinary read error.
      return { resource, status: "error", driftedProperties: [], errorMessage: getErrorMessage(err) };
    }
    if (!licensed) {
      return {
        resource,
        status: "error",
        driftedProperties: [],
        errorMessage:
          resource.requiresLicense === "P1"
            ? "Needs Microsoft Entra ID P1 or P2. This tenant has neither."
            : "Needs Microsoft Entra ID P2. This tenant does not have it.",
        licenseRequired: resource.requiresLicense,
      };
    }
  }

  try {
    const response = await graphFetch(resource.graphEndpoint, {
      scopes: resource.readScopes,
      beta: resource.beta,
    });
    const body = (await response.json()) as Record<string, unknown>;

    // The whole GET body is the resource, except for group settings: they arrive with the
    // tenant's banned password list, so only the watched values leave this line.
    const payload = resource.comparison === "group-settings" ? watchedGroupSettings(resource.desired, body) : body;
    const drifts = resource.comparison
      ? compareByRule(resource.comparison, resource.desired, payload)
      : diffBaseline(resource.desired, withDefaults(payload, resource.nullMeans));
    return {
      resource,
      status: drifts.length === 0 ? "matches" : "drifts",
      driftedProperties: drifts,
      actual: payload,
    };
  } catch (err) {
    // A compared resource always exists in a tenant: its 404 is a failed read.
    if (err instanceof GraphApiError && err.status === 404 && !resource.comparison) {
      return {
        resource,
        status: "missing",
        driftedProperties: [],
        errorMessage: "Resource does not exist in this tenant.",
        actual: null,
      };
    }
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage:
        resource.comparison === "group-settings" && err instanceof GraphApiError && err.status === 403
          ? GROUP_SETTINGS_REFUSED
          : getErrorMessage(err),
      ...licenseRequiredOf(err),
    };
  }
}

/**
 * Verify a posture against one tenant — the engine core, decoupled from
 * React state.
 *
 * Reads each resource via direct Microsoft Graph using the delegated
 * `readScopes` declared on the resource, runs them in parallel, and
 * builds a `BaselineVerifyResult` with both the posture and category
 * context (so unified-overview UIs have everything they need to render
 * a row without joining additional state).
 *
 * Takes `graphFetch` explicitly so the same engine serves every caller:
 * `useBaselineVerify` binds it to the active tenant, and
 * `verifyAllCategories` runs it for the Drift Overview and headless for
 * the backend drift report.
 */
export async function verifyPosture(
  graphFetch: GraphFetch,
  category: BaselineCategory,
  posture: BaselinePosture,
): Promise<BaselineVerifyResult> {
  const results = await Promise.all(
    posture.resources.map((r) => verifyResource(graphFetch, r)),
  );
  const totalDrifts = results.reduce(
    (sum, r) => sum + r.driftedProperties.length,
    0,
  );
  const errorCount = results.filter((r) => r.status === "error" && !r.licenseRequired).length;
  return {
    posture,
    category,
    resources: results,
    totalDriftedProperties: totalDrifts,
    errorCount,
    verifiedAt: new Date().toISOString(),
  };
}
