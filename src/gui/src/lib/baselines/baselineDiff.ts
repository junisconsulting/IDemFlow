/**
 * Baseline diff engine — compares a `desired` payload (from a baseline
 * template) against a `current` payload (live state from Microsoft Graph)
 * and produces a property-level drift list (`DriftedProperty[]`), the
 * shape DriftDiffViewer and the severity classification read.
 *
 * Design rules:
 *   1. Only properties present in `desired` are checked. Properties that
 *      exist in the live state but NOT in our baseline are silently
 *      ignored — admins can layer customizations on top without verify
 *      treating them as drift.
 *   2. Property paths are dotted (e.g. `defaultUserRolePermissions.allowedToCreateApps`)
 *      so the diff viewer can render nested fields cleanly.
 *   3. Arrays are compared with deep equality. Order matters today —
 *      Microsoft tends to return arrays in stable order for the
 *      endpoints we hit, but if we observe ordering churn in practice
 *      we'll need a per-property "treat as set" flag.
 */

import type { DriftedProperty } from "@/types/baselines";

/**
 * Strict structural equality. Handles primitives, nulls, arrays, and
 * plain objects. Stops at primitive comparison; doesn't recurse into
 * Date / Map / Set (Graph responses don't use them).
 */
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
 * True for plain objects (recursable). False for arrays, primitives,
 * null. Microsoft Graph responses don't ship class instances, so a
 * `typeof === "object"` + non-array + non-null check is sufficient.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

/**
 * Recursively diff a desired object against a live current object. Each
 * leaf disagreement produces one DriftedProperty entry. The walk is
 * driven by `desired`'s shape — keys present only in `current` are not
 * reported.
 *
 * `propertyPath` is built up from the recursion stack; the resulting
 * string uses dot notation (`defaultUserRolePermissions.allowedToCreateApps`)
 * so the diff viewer can render the source location.
 */
export function diffBaseline(
  desired: Record<string, unknown>,
  current: unknown,
): DriftedProperty[] {
  const drifts: DriftedProperty[] = [];

  const walk = (d: unknown, c: unknown, path: string[]): void => {
    // Recurse only when BOTH sides are plain objects. If `desired` is an
    // object but `current` is null / undefined / a primitive / an array,
    // we stop recursing and emit a drift at this level — the structure
    // itself is the divergence.
    if (isPlainObject(d) && isPlainObject(c)) {
      for (const key of Object.keys(d)) {
        walk(d[key], c[key], [...path, key]);
      }
      return;
    }

    // Leaf comparison
    if (!deepEqual(d, c)) {
      drifts.push({
        propertyName: path.join("."),
        desiredValue: d,
        currentValue: c,
      });
    }
  };

  walk(desired, current, []);
  return drifts;
}

/** Single leaf in a posture's declared payload */
export interface DeclaredLeaf {
  /** Dotted path (e.g. `defaultUserRolePermissions.allowedToCreateApps`) */
  propertyName: string;
  /** Value declared by the posture */
  desiredValue: unknown;
}

/**
 * Walk a `desired` payload and emit one entry per leaf (primitive,
 * array, or null). Object-valued nodes are recursed into so admins see
 * the actual property=value pairs the verify checked, not just the
 * top-level keys.
 *
 * Used in the Verify dialog to make a green checkmark concrete: the
 * admin sees exactly which property values were confirmed, so a Match
 * on SMS (state=disabled) is visually distinct from a Match on FIDO2
 * (state=enabled). Without this, both display as "Matches" and the
 * admin has to consult the posture rationale to know what was checked.
 */
export function enumerateDesiredLeaves(
  desired: Record<string, unknown>,
): DeclaredLeaf[] {
  const leaves: DeclaredLeaf[] = [];

  const walk = (value: unknown, path: string[]): void => {
    if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        walk(value[key], [...path, key]);
      }
      return;
    }
    leaves.push({ propertyName: path.join("."), desiredValue: value });
  };

  walk(desired, []);
  return leaves;
}
