/**
 * Baseline apply (Phase 4) — builds the surgical PATCH body that
 * remediates a drifted resource without overwriting properties we
 * don't care about.
 *
 * Microsoft Graph PATCH semantics for complex types are commonly
 * "replace the whole subtree" — i.e. PATCH-ing
 *   { defaultUserRolePermissions: { allowedToCreateApps: false } }
 * onto a current state of
 *   { defaultUserRolePermissions: {
 *       allowedToCreateApps: true,
 *       allowedToCreateSecurityGroups: true,
 *       allowedToReadOtherUsers: true } }
 * could drop the unmentioned siblings (`allowedToCreateSecurityGroups`,
 * `allowedToReadOtherUsers`) on some endpoints.
 *
 * To stay safe across endpoints, this builder always sends the FULL
 * current shape of any top-level key that contains a drift, with the
 * desired values deep-merged in. That way, even if Graph treats the
 * patch as wholesale replacement, no sibling property is wiped.
 *
 * Properties NOT touched by drifts are simply omitted from the PATCH
 * body — keeping the change surface as small as possible.
 */

import type { BaselineResource, DriftedProperty } from "@/types/baselines";

/** Plain-object guard (rejects arrays and null) */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

/**
 * Recursively merge `source` over `target`, returning a new object.
 * Both inputs are assumed to be plain objects. Arrays and primitives
 * in `source` replace whatever is at the same path in `target`.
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
 * Set a value at a dotted path in `target`, creating intermediate
 * plain-object segments as needed. Used to project a list of drifted
 * leaves back into a sparse object shape that mirrors `desired`.
 */
function setByPath(
  target: Record<string, unknown>,
  path: string[],
  value: unknown,
): void {
  let cursor = target;
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i];
    const next = cursor[segment];
    if (!isPlainObject(next)) {
      cursor[segment] = {};
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[path[path.length - 1]] = value;
}

/**
 * Build the PATCH body for a single resource.
 *
 * Inputs:
 *   - `desired`: the template's declared values (Graph schema). Only
 *     consulted as a fallback shape — the actual values written are
 *     taken from `drifts` so that per-property apply only fixes the
 *     leaves the admin selected.
 *   - `current`: the live tenant state (also Graph schema; just fetched)
 *   - `drifts`:  the verify-time drifts that need to be fixed. Pass a
 *     subset to apply only specific leaves.
 *
 * Output: minimal PATCH body containing only the top-level keys that
 * have at least one drift inside them. For object-valued keys the body
 * carries the deep-merged subtree (current state + selected leaves);
 * for primitives/arrays the body carries the drift's desired value.
 *
 * Critical for per-property apply: only the leaves listed in `drifts`
 * are projected into the PATCH. Other still-drifted siblings (that the
 * admin chose NOT to fix) are NOT overwritten — current values for
 * those are preserved via the deep-merge.
 */
export function buildPatchBody(
  desired: Record<string, unknown>,
  current: Record<string, unknown>,
  drifts: DriftedProperty[],
): Record<string, unknown> {
  if (drifts.length === 0) return {};

  // Project the requested drifts back into a sparse desired shape. Only
  // the selected leaves end up here — siblings absent from `drifts` are
  // intentionally omitted.
  const projectedDesired: Record<string, unknown> = {};
  for (const drift of drifts) {
    const path = drift.propertyName.split(".");
    setByPath(projectedDesired, path, drift.desiredValue);
  }

  // Distinct top-level keys that have at least one drift inside
  const driftedTopKeys = new Set(drifts.map((d) => d.propertyName.split(".")[0]));

  const body: Record<string, unknown> = {};
  for (const key of driftedTopKeys) {
    // Skip keys that the template never declared — defensive against
    // diff entries that somehow target an undeclared path.
    if (!(key in desired)) continue;
    const projectedValue = projectedDesired[key];
    const currentValue = current[key];

    if (isPlainObject(projectedValue) && isPlainObject(currentValue)) {
      // Both objects → preserve every sibling in current, swap only
      // the leaves that were actually projected from `drifts`.
      body[key] = deepMerge(currentValue, projectedValue);
    } else {
      // Primitive, array, or shape mismatch → use the projected value
      // (which is the drift's desiredValue) verbatim.
      body[key] = projectedValue;
    }
  }
  return body;
}

/**
 * The exact body Apply sends to fix `drifts` on one resource: the
 * surgical PATCH body, plus the resource's `@odata.type` when it declares
 * one. Microsoft Graph rejects PATCH on authenticationMethodConfigurations
 * entries (and any other polymorphic collection member) without it. It is
 * added AFTER buildPatchBody so it never takes part in the diff/merge —
 * a wire-format requirement, not a baseline property. Empty when there is
 * nothing to patch. The config export uses it too, so its `patch` is the
 * body Apply would send.
 */
export function buildApplyBody(
  resource: BaselineResource,
  current: Record<string, unknown>,
  drifts: DriftedProperty[],
): Record<string, unknown> {
  const body = buildPatchBody(resource.desired, current, drifts);
  if (Object.keys(body).length > 0 && resource.odataType) {
    body["@odata.type"] = resource.odataType;
  }
  return body;
}

/**
 * Whether a given baseline resource can be remediated automatically.
 * Resources without `writeScopes` are verify-only by design (e.g.
 * Microsoft Graph rejects PATCH on built-in authenticationStrengthPolicy
 * objects). Apply skips them with a clear UI label.
 */
export function isResourceWritable(writeScopes: string[] | undefined): boolean {
  return Array.isArray(writeScopes) && writeScopes.length > 0;
}

/** Why Apply skips a verify-only resource, and where to change it: one without a portal link is not in the admin center. */
export function verifyOnlyReason({ portalUrl }: Pick<BaselineResource, "portalUrl">): string {
  return `IDemFlow checks this setting but does not write it. Change it ${portalUrl ? "in the Microsoft Entra admin center" : "with Microsoft Graph PowerShell"}.`;
}
