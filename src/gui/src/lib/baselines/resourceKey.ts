/**
 * Stable per-resource identity used for React keys, drift-tracking
 * composite keys (`${resourceKey}::${propertyName}`), and any other
 * uniqueness-sensitive site within Configuration Management.
 *
 * Rationale:
 *   - Singleton resources are uniquely identified by their
 *     `graphEndpoint` because each posture declares each endpoint once.
 *   - Aggregate resources share one endpoint per category (the three CA
 *     checks, the three PIM tiers), so their key adds the check.
 *
 * The override-store still keys by `graphEndpoint` (one shared override
 * per endpoint). Aggregate resources are not overridable — the UI gates
 * the customize editor for them so no override is ever persisted under
 * a colliding key.
 */

import type { BaselineResource } from "@/types/baselines";

/** Compose a stable, unique-per-resource key */
export function resourceKey(resource: BaselineResource): string {
  if (
    resource.kind === "aggregate-tier-compliance" &&
    resource.aggregateCheck
  ) {
    const check = resource.aggregateCheck;
    // The discriminating field differs per evaluator (PIM splits by
    // tier, CA by check kind) and all siblings share one graphEndpoint,
    // so the key must include it or they collapse onto each other.
    const variant = check.type === "pim-tier" ? check.tier : check.check;
    return `${resource.graphEndpoint}::${check.type}::${variant}`;
  }
  return resource.graphEndpoint;
}

/**
 * True when the resource is an aggregate-style kind that does not map
 * 1:1 to a Graph endpoint and is not customisable / not applyable via
 * the engine. UI sites use this to gate apply CTAs and override
 * editors.
 */
export function isAggregateKind(resource: BaselineResource): boolean {
  return resource.kind === "aggregate-tier-compliance";
}
