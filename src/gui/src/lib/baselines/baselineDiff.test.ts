/**
 * Characterization tests for the baseline diff engine
 * (src/lib/baselines/baselineDiff.ts).
 *
 * diffBaseline performs a desired-driven recursive deep diff: it walks
 * the shape of `desired` and reports every leaf whose live value
 * diverges as a DriftedProperty with a dotted path. These tests pin
 * down the current behavior with minimal inline fixtures — they are
 * deliberately independent of the real POSTURE_CATALOG content.
 */

import { describe, it, expect } from "vitest";
import {
  diffBaseline,
  enumerateDesiredLeaves,
} from "@/lib/baselines/baselineDiff";

// Flat (non-nested) property comparison — the simplest drift shape.
describe("diffBaseline — flat properties", () => {
  it("returns no drift when every desired property matches", () => {
    const desired = { allowInvitesFrom: "adminsAndGuestInviters", allowedToUseSspr: true };
    const current = { allowInvitesFrom: "adminsAndGuestInviters", allowedToUseSspr: true };
    expect(diffBaseline(desired, current)).toEqual([]);
  });

  it("reports a drifted scalar with its path, desired and current values", () => {
    const drifts = diffBaseline({ allowedToUseSspr: true }, { allowedToUseSspr: false });
    expect(drifts).toEqual([
      { propertyName: "allowedToUseSspr", desiredValue: true, currentValue: false },
    ]);
  });

  it("reports one drift per divergent leaf, in desired key order", () => {
    const desired = { a: 1, b: "match", c: 3 };
    const current = { a: 9, b: "match", c: 7 };
    expect(diffBaseline(desired, current)).toEqual([
      { propertyName: "a", desiredValue: 1, currentValue: 9 },
      { propertyName: "c", desiredValue: 3, currentValue: 7 },
    ]);
  });

  it("ignores properties present in current but absent from desired", () => {
    // Admin customizations layered on top of the baseline must not count as drift.
    const drifts = diffBaseline({ a: 1 }, { a: 1, extra: "custom", nested: { x: true } });
    expect(drifts).toEqual([]);
  });

  it("does not coerce types — a number never matches its string form", () => {
    expect(diffBaseline({ top: 1 }, { top: "1" })).toHaveLength(1);
  });
});

// Nested objects — recursion happens only when BOTH sides are plain objects.
describe("diffBaseline — nested objects", () => {
  it("builds dotted paths for nested drift and skips matching siblings", () => {
    const desired = {
      defaultUserRolePermissions: { allowedToCreateApps: false, allowedToCreateSecurityGroups: false },
    };
    const current = {
      defaultUserRolePermissions: { allowedToCreateApps: true, allowedToCreateSecurityGroups: false },
    };
    expect(diffBaseline(desired, current)).toEqual([
      {
        propertyName: "defaultUserRolePermissions.allowedToCreateApps",
        desiredValue: false,
        currentValue: true,
      },
    ]);
  });

  it("ignores extra live keys inside a nested object", () => {
    const desired = { perms: { a: true } };
    const current = { perms: { a: true, undeclared: "ignored" } };
    expect(diffBaseline(desired, current)).toEqual([]);
  });

  it("reports a desired-only leaf with currentValue undefined", () => {
    const drifts = diffBaseline({ perms: { a: true } }, { perms: {} });
    // toStrictEqual pins that currentValue is literally present as undefined.
    expect(drifts).toStrictEqual([
      { propertyName: "perms.a", desiredValue: true, currentValue: undefined },
    ]);
  });

  it("emits one structural drift when desired expects an object but current holds a non-object", () => {
    const desired = { perms: { a: true, b: false } };
    // Recursion stops at the shape mismatch — the whole subtree is ONE drift.
    for (const currentValue of [null, "scalar", [1, 2]] as const) {
      const drifts = diffBaseline(desired, { perms: currentValue });
      expect(drifts).toEqual([
        { propertyName: "perms", desiredValue: { a: true, b: false }, currentValue },
      ]);
    }
  });
});

// Arrays are compared as whole values with deep equality; order matters.
describe("diffBaseline — arrays", () => {
  it("treats deep-equal arrays (including object elements) as matching", () => {
    const desired = { targets: [{ id: "all_users", targetType: "group" }] };
    const current = { targets: [{ id: "all_users", targetType: "group" }] };
    expect(diffBaseline(desired, current)).toEqual([]);
  });

  it("reports drift when element order differs (whole-value comparison)", () => {
    const drifts = diffBaseline({ list: [1, 2] }, { list: [2, 1] });
    expect(drifts).toEqual([
      { propertyName: "list", desiredValue: [1, 2], currentValue: [2, 1] },
    ]);
  });

  it("reports drift when array lengths differ", () => {
    expect(diffBaseline({ list: ["a"] }, { list: ["a", "b"] })).toHaveLength(1);
  });
});

// Null vs undefined vs concrete values are all distinct.
describe("diffBaseline — null and undefined handling", () => {
  it("treats null as matching only null", () => {
    expect(diffBaseline({ v: null }, { v: null })).toEqual([]);
    // null vs missing key (undefined) IS drift
    expect(diffBaseline({ v: null }, {})).toHaveLength(1);
    // null vs a concrete falsy value IS drift
    expect(diffBaseline({ v: null }, { v: false })).toHaveLength(1);
  });

  it("emits a drift with an EMPTY propertyName when the whole current payload is not an object", () => {
    // Oddity (characterized, not fixed): when `current` itself is null the
    // top-level walk hits the shape-mismatch leaf with an empty path, so
    // propertyName is "". Downstream, buildPatchBody skips "" because it is
    // not a key of desired — such a drift can never be applied.
    const drifts = diffBaseline({ a: 1 }, null);
    expect(drifts).toEqual([
      { propertyName: "", desiredValue: { a: 1 }, currentValue: null },
    ]);
  });
});

// enumerateDesiredLeaves flattens a desired payload into per-leaf entries
// for the Verify dialog ("what exactly was checked").
describe("enumerateDesiredLeaves", () => {
  it("emits one entry per flat leaf", () => {
    expect(enumerateDesiredLeaves({ a: 1, b: "x" })).toEqual([
      { propertyName: "a", desiredValue: 1 },
      { propertyName: "b", desiredValue: "x" },
    ]);
  });

  it("recurses into nested objects and builds dotted paths", () => {
    expect(enumerateDesiredLeaves({ perms: { a: true, b: false } })).toEqual([
      { propertyName: "perms.a", desiredValue: true },
      { propertyName: "perms.b", desiredValue: false },
    ]);
  });

  it("treats arrays and null as single leaves (no recursion into arrays)", () => {
    expect(enumerateDesiredLeaves({ list: [1, 2], v: null })).toEqual([
      { propertyName: "list", desiredValue: [1, 2] },
      { propertyName: "v", desiredValue: null },
    ]);
  });

  it("produces no leaves for empty objects", () => {
    // Oddity (characterized): an empty-object-valued node yields NO leaf,
    // so it would be invisible in the Verify dialog's checked-property list.
    expect(enumerateDesiredLeaves({})).toEqual([]);
    expect(enumerateDesiredLeaves({ emptySubtree: {} })).toEqual([]);
  });
});
