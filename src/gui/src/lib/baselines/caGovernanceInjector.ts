/**
 * Injects a tenant's Conditional Access configuration into the CA
 * aggregate resources before verify runs.
 *
 * Why an injector rather than a lookup inside the evaluator: the
 * evaluator is called as `(graphFetch, resource)` and has no way to
 * learn which tenant that graphFetch is bound to. It could ask Graph
 * (`GET /organization`), but every caller of `verifyPosture` already
 * holds the tenant id, and the engine already has exactly this seam —
 * `applyOverridesToPosture` rewrites `desired` from server-side config
 * immediately before each verify. Following it keeps `verifyPosture`'s
 * signature unchanged and, more importantly, keeps the evaluator pure
 * over its inputs so it can be unit-tested without a network stub.
 *
 * This deliberately does NOT reuse `applyOverridesToPosture`: that
 * function keys overrides by `graphEndpoint` and skips any endpoint
 * shared by more than one resource — a guard whose own comment names
 * "all CA policies" as the case it protects against. All three CA
 * checks share one endpoint by design, so routing through it would skip
 * every one of them.
 */

import { getErrorMessage } from "@/lib/errors";
import type { BaselinePosture } from "@/types/baselines";
import type { CaTenantGovernance } from "@/types/caGovernance";

/**
 * What the CA checks say while the instance's CA governance store is not
 * read, or null once it is. `useCaGovernance` hands this out as the
 * `unreadable` key in place of the stored config, so the checks hold with
 * this sentence instead of reporting "not configured" — the same rule
 * `postureChoicesHold` applies to the posture choices. A refusal carries the
 * backend's own sentence (for a missing role: which one, and to sign out and
 * back in).
 */
export function caGovernanceHold(read: {
  known: boolean;
  isLoading: boolean;
  error: unknown;
}): string | null {
  if (read.known) return null;
  if (read.isLoading) return "Reading this instance's CA governance…";
  return (
    "CA governance unreadable — this instance's approved snapshots and break-glass accounts could not be read, so the Conditional Access checks are held instead of reporting them as not configured. " +
    getErrorMessage(read.error)
  );
}

/**
 * Return a posture whose CA governance resources carry `config` in
 * their `desired` payload. Any other posture is returned untouched, so
 * callers can apply this unconditionally to every category.
 *
 * All three keys go onto all three resources. Each evaluator reads only
 * what its check needs, and one shared shape is cheaper than three
 * per-check projections that would have to stay in sync.
 */
export function applyCaGovernanceToPosture(
  posture: BaselinePosture,
  config: CaTenantGovernance | undefined,
): BaselinePosture {
  if (!config || Object.keys(config).length === 0) return posture;

  let changed = false;
  const resources = posture.resources.map((resource) => {
    if (resource.aggregateCheck?.type !== "ca-governance") return resource;
    changed = true;
    return { ...resource, desired: { ...resource.desired, ...config } };
  });

  return changed ? { ...posture, resources } : posture;
}
