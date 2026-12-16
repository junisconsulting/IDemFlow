import { useCallback, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActivePostures } from "@/hooks/useActivePostures";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import { postureChoicesHold } from "@/lib/baselines/postureChoices";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { getErrorMessage } from "@/lib/errors";
import { buildApplyBody, isResourceWritable } from "@/lib/baselines/baselineApply";
import type {
  BaselineApplyResult,
  BaselineResource,
  BaselineResourceApplyResult,
  BaselineVerifyResult,
  DriftedProperty,
} from "@/types/baselines";

/**
 * Patch a single drifted resource via direct Microsoft Graph.
 *
 * Workflow:
 *   1. Re-fetch current state — avoids racing against in-tenant edits
 *      between verify and apply, and gives the patch builder the full
 *      sibling structure for safe deep-merging.
 *   2. Build a surgical PATCH body via lib/baselines/baselineApply.ts.
 *   3. PATCH the same endpoint with the delegated `writeScopes`
 *      declared on the resource.
 */
async function applyResource(
  graphFetch: ReturnType<typeof useGraphFetch>,
  resource: BaselineResource,
  drifts: DriftedProperty[],
): Promise<BaselineResourceApplyResult> {
  // Aggregate-tier-compliance is verify-only by design — there is no
  // single PATCH target that fixes all violations across N roles. The
  // admin remediates per-role on the dedicated domain page (today
  // /tiering/pim for PIM). Skip with a clear pointer rather than failing.
  if (resource.kind === "aggregate-tier-compliance") {
    return {
      resource,
      outcome: "skipped",
      appliedProperties: [],
      skipReason:
        "Aggregate-tier compliance is verify-only. Remediate individual role policies on the dedicated domain page (e.g. /tiering/pim for PIM).",
    };
  }

  // Skip read-only resources (no writeScopes declared) — used for the
  // built-in authenticationStrengthPolicy entries that Microsoft Graph
  // rejects PATCH on.
  if (!isResourceWritable(resource.writeScopes)) {
    return {
      resource,
      outcome: "skipped",
      appliedProperties: [],
      skipReason:
        "Microsoft Graph does not allow PATCH on this resource (e.g. built-in object). Fix manually in the relevant admin centre.",
    };
  }

  if (drifts.length === 0) {
    return {
      resource,
      outcome: "skipped",
      appliedProperties: [],
      skipReason: "No drift detected — nothing to apply.",
    };
  }

  try {
    // 1. Re-read the current state of the endpoint the PATCH targets.
    const fresh = await graphFetch(resource.graphEndpoint, {
      scopes: resource.readScopes,
      beta: resource.beta,
    });
    const current = (await fresh.json()) as Record<string, unknown>;

    // 2. Build the minimal-but-safe PATCH body, `@odata.type` included.
    const patchBody = buildApplyBody(resource, current, drifts);

    if (Object.keys(patchBody).length === 0) {
      return {
        resource,
        outcome: "skipped",
        appliedProperties: [],
        skipReason: "Nothing to patch (drift may have been fixed already).",
      };
    }

    // 3. PATCH with delegated writeScopes.
    await graphFetch(resource.graphEndpoint, {
      method: "PATCH",
      scopes: resource.writeScopes,
      beta: resource.beta,
      body: JSON.stringify(patchBody),
    });

    return {
      resource,
      outcome: "applied",
      appliedProperties: drifts.map((d) => d.propertyName),
    };
  } catch (err) {
    return {
      resource,
      outcome: "failed",
      appliedProperties: [],
      errorMessage: getErrorMessage(err),
    };
  }
}

/**
 * Apply a verify result against one tenant — the engine core, decoupled
 * from React state.
 *
 * Applies fixes for every drifted resource sequentially. Sequential
 * (not parallel) so per-resource failures stay easy to triage and the
 * toast stream is readable. With ≤6 resources per posture, latency cost
 * is negligible.
 *
 * `onProgress` reports the index of the actionable resource currently
 * being applied.
 */
async function applyVerifyResult(
  graphFetch: GraphFetch,
  verifyResult: BaselineVerifyResult,
  onProgress?: (index: number) => void,
): Promise<BaselineApplyResult> {
  onProgress?.(0);

  // Only drifted resources are actionable (PATCH). A missing resource is
  // not: a singleton 404 means the endpoint itself is absent (not the
  // body), so creating it is not a meaningful operation.
  const driftedResources = verifyResult.resources.filter(
    (r) => r.status === "drifts",
  );
  const otherResources = verifyResult.resources.filter(
    (r) => !driftedResources.includes(r),
  );

  const applied: BaselineResourceApplyResult[] = [];

  for (let i = 0; i < driftedResources.length; i++) {
    onProgress?.(i);
    const r = driftedResources[i];
    applied.push(
      await applyResource(graphFetch, r.resource, r.driftedProperties),
    );
  }

  // Pass-through entries for the non-actionable resources, so the
  // resulting list is parallel to the verify result list.
  const passthrough: BaselineResourceApplyResult[] = otherResources.map(
    (r) => ({
      resource: r.resource,
      outcome: "skipped",
      appliedProperties: [],
      skipReason:
        r.status === "matches"
          ? "Already matches baseline."
          : r.status === "missing"
            ? "Singleton resource is missing — cannot create via apply. Configure manually in the relevant admin centre."
            : "Verify failed; resolve the read error before applying.",
    }),
  );

  const allResults = [...applied, ...passthrough];
  const appliedCount = applied
    .filter((r) => r.outcome === "applied")
    .reduce((sum, r) => sum + r.appliedProperties.length, 0);
  const errorCount = applied.filter((r) => r.outcome === "failed").length;
  const skippedCount = allResults.filter(
    (r) => r.outcome === "skipped",
  ).length;

  return {
    posture: verifyResult.posture,
    category: verifyResult.category,
    resources: allResults,
    appliedCount,
    errorCount,
    skippedCount,
    appliedAt: new Date().toISOString(),
  };
}

/**
 * useBaselineApply — direct Microsoft Graph remediation engine for the
 * active tenant. React-state wrapper around `applyVerifyResult` /
 * `applyResource`, exposing `isApplying` + `progressIndex` for the UI.
 *
 * The hook does NOT call useBaselineVerify internally — the caller
 * (typically VerifyBaselineDialog) re-runs verify after apply to
 * confirm the changes landed.
 *
 * Both apply functions refuse while the instance's posture choices are
 * not known (`holdReason`), even when a caller forgot to disable its
 * button: drift computed against the uncustomised postures would write
 * shipped defaults over the tenant's customised configuration.
 */
export function useBaselineApply() {
  const graphFetch = useGraphFetch();
  const [isApplying, setIsApplying] = useState(false);
  const [progressIndex, setProgressIndex] = useState<number | null>(null);
  const holdReason = postureChoicesHold([usePostureOverrides(), useActivePostures()]);

  const applyAll = useCallback(
    async (verifyResult: BaselineVerifyResult): Promise<BaselineApplyResult> => {
      if (holdReason) throw new Error(holdReason);
      setIsApplying(true);
      setProgressIndex(0);
      try {
        return await applyVerifyResult(graphFetch, verifyResult, setProgressIndex);
      } finally {
        setProgressIndex(null);
        setIsApplying(false);
      }
    },
    [graphFetch, holdReason],
  );

  /**
   * Apply a *subset* of drifts on a single resource. Used by the per-
   * property "Fix this" button on the Drift Overview, where the admin
   * wants to remediate one specific leaf without touching siblings.
   *
   * Re-uses the same patch builder as the bulk path — projection of the
   * drifts onto the desired tree (see lib/baselines/baselineApply.ts)
   * guarantees that unselected siblings keep their current value.
   */
  const applyOne = useCallback(
    async (
      resource: BaselineResource,
      drifts: DriftedProperty[],
    ): Promise<BaselineResourceApplyResult> => {
      if (holdReason) throw new Error(holdReason);
      setIsApplying(true);
      try {
        return await applyResource(graphFetch, resource, drifts);
      } finally {
        setIsApplying(false);
      }
    },
    [graphFetch, holdReason],
  );

  return { applyAll, applyOne, isApplying, progressIndex, holdReason };
}
