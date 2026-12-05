/**
 * Posture override layer — sparse admin customisations applied on top
 * of the opinionated `desired` payloads from postureCatalog.ts.
 *
 * Design model:
 *   - Recommendations stay in code (postureCatalog.ts) — they are
 *     versioned, reviewed, and treated as product source of truth.
 *   - Overrides live in tenant-shared storage (server-side JSON file)
 *     and are deep-merged ON TOP of the recommendation right before
 *     verify or apply.
 *   - Sparse-by-default: an override only carries the leaves an admin
 *     intentionally diverged on, so when we ship updates to the
 *     recommendation the admin keeps benefitting from them for every
 *     leaf they haven't explicitly customised.
 *
 * Storage shape (one source of truth: `PostureOverridesMap`):
 *
 *   {
 *     [categoryId]: {
 *       [postureId]: {
 *         [graphEndpoint]: { ...sparse desired-shaped override... }
 *       }
 *     }
 *   }
 */

import type { BaselinePosture } from "@/types/baselines";

/** Sparse override for a single resource — same nested shape as `desired` */
export type ResourceOverride = Record<string, unknown>;

/** All resource overrides for a given (category, posture) pair, keyed by graphEndpoint */
export type PostureOverrides = Record<string, ResourceOverride>;

/** Full override tree (entire tenant) */
export type PostureOverridesMap = Record<
  string, // categoryId
  Record<
    string, // postureId
    PostureOverrides
  >
>;

/** Plain-object guard (rejects arrays and null) */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

/**
 * Recursive deep-merge. `source` wins for primitives, arrays, and
 * shape mismatches. Both inputs are treated as immutable; the return
 * value is always a fresh object.
 */
function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...target };
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = result[key];
    if (isPlainObject(sv) && isPlainObject(tv)) {
      result[key] = deepMerge(tv, sv);
    } else {
      result[key] = sv;
    }
  }
  return result;
}

/**
 * Build a fresh `BaselinePosture` whose `resources[].desired` reflects
 * the admin's overrides applied on top of the recommendation. The
 * recommendation object itself is never mutated.
 *
 * Resources without an override pass through unchanged. Overrides
 * targeting a `graphEndpoint` not declared in the posture are silently
 * ignored — the safe failure mode is "verify still works against the
 * shipped recommendation."
 */
export function applyOverridesToPosture(
  posture: BaselinePosture,
  overrides: PostureOverrides | undefined,
): BaselinePosture {
  if (!overrides || Object.keys(overrides).length === 0) {
    return posture;
  }
  // Several resources can share one graphEndpoint (e.g. the CA checks, the
  // PIM tiers). Overrides are keyed by endpoint, so applying one when the endpoint
  // is shared would fan the same change out to every sibling. Only apply an
  // override for an endpoint owned by exactly one resource; a shared-endpoint
  // override cannot target a single sibling and is skipped (the UI already
  // prevents persisting these, this is the defensive backstop).
  const endpointCounts = new Map<string, number>();
  for (const r of posture.resources) {
    endpointCounts.set(r.graphEndpoint, (endpointCounts.get(r.graphEndpoint) ?? 0) + 1);
  }
  return {
    ...posture,
    resources: posture.resources.map((resource) => {
      const override = overrides[resource.graphEndpoint];
      if (!override || Object.keys(override).length === 0) {
        return resource;
      }
      if ((endpointCounts.get(resource.graphEndpoint) ?? 0) > 1) {
        return resource;
      }
      return {
        ...resource,
        desired: deepMerge(resource.desired, override),
      };
    }),
  };
}

/**
 * Compute the sparse diff between an admin-edited desired object and
 * the recommendation. Used at save time so the persisted override only
 * contains the leaves that genuinely diverge — keeps storage small,
 * keeps the audit trail clean, and lets recommendation updates flow
 * through automatically for everything the admin did not touch.
 *
 * Walks `edited` and emits a leaf into the result whenever the value
 * differs from the corresponding leaf in `recommended`. Object-valued
 * nodes are recursed; arrays/primitives are compared with deep equal.
 *
 * Edge case: if the admin removes a key from `edited` that exists in
 * `recommended`, this diff treats it as "no change" (the key isn't
 * walked because we drive the walk by `edited`). For Phase A, dropping
 * a key cannot disable monitoring of that property — that's a
 * deliberate Phase B feature.
 */
export function diffAgainstRecommendation(
  edited: Record<string, unknown>,
  recommended: Record<string, unknown>,
): ResourceOverride {
  const out: ResourceOverride = {};
  for (const key of Object.keys(edited)) {
    const ev = edited[key];
    const rv = recommended[key];
    if (isPlainObject(ev) && isPlainObject(rv)) {
      const nested = diffAgainstRecommendation(ev, rv);
      if (Object.keys(nested).length > 0) out[key] = nested;
      continue;
    }
    if (!deepEqual(ev, rv)) out[key] = ev;
  }
  return out;
}

/** Deep equality used by the diff (mirrors baselineDiff.ts so behavior is identical) */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  const aIsArray = Array.isArray(a);
  const bIsArray = Array.isArray(b);
  if (aIsArray !== bIsArray) return false;
  if (aIsArray && bIsArray) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const aKeys = Object.keys(a as Record<string, unknown>);
  const bKeys = Object.keys(b as Record<string, unknown>);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) =>
    deepEqual(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
    ),
  );
}

/**
 * Count override leaves across an entire (category, posture) pair.
 * Used by the catalog card and the Drift Overview audit banner so
 * admins instantly see how far their tenant diverges from the shipped
 * recommendation.
 */
export function countOverrideLeaves(
  overrides: PostureOverrides | undefined,
): number {
  if (!overrides) return 0;
  let count = 0;
  const walk = (value: unknown) => {
    if (isPlainObject(value)) {
      for (const v of Object.values(value)) walk(v);
      return;
    }
    count += 1;
  };
  for (const resourceOverride of Object.values(overrides)) {
    walk(resourceOverride);
  }
  return count;
}
