import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { GraphApiError, getErrorMessage, licenseRequiredOf } from "@/lib/errors";
import { diffBaseline } from "@/lib/baselines/baselineDiff";
import { compareByRule } from "@/lib/baselines/appPolicyComparison";
import { verifyPimTierCompliance } from "@/lib/baselines/pimAggregateVerifier";
import { verifyCaGovernance } from "@/lib/baselines/caAggregateVerifier";
import type {
  BaselineCategory,
  BaselinePosture,
  BaselineResource,
  BaselineResourceVerifyResult,
  BaselineVerifyResult,
} from "@/types/baselines";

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

  try {
    const response = await graphFetch(resource.graphEndpoint, {
      scopes: resource.readScopes,
      beta: resource.beta,
    });
    const payload = (await response.json()) as Record<string, unknown>;

    // The whole GET body is the resource.
    const drifts = resource.comparison
      ? compareByRule(resource.comparison, resource.desired, payload)
      : diffBaseline(resource.desired, payload);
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
      errorMessage: getErrorMessage(err),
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
  const errorCount = results.filter((r) => r.status === "error").length;
  return {
    posture,
    category,
    resources: results,
    totalDriftedProperties: totalDrifts,
    errorCount,
    verifiedAt: new Date().toISOString(),
  };
}
