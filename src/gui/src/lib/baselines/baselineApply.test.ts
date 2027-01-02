/**
 * Characterization tests for buildPatchBody
 * (src/lib/baselines/baselineApply.ts) — the highest-risk piece of the
 * apply pipeline.
 *
 * Invariant under test: the PATCH body is a projection of ONLY the
 * selected drifted paths merged onto the CURRENT live state — never the
 * full desired object. Microsoft Graph PATCH replaces whole subtrees,
 * so every unselected sibling inside a patched subtree must survive
 * with its current value.
 */

import { describe, it, expect } from "vitest";
import {
  buildPatchBody,
  isResourceWritable,
  verifyOnlyReason,
} from "@/lib/baselines/baselineApply";
import type { DriftedProperty } from "@/types/baselines";

/**
 * Shorthand DriftedProperty factory. `currentValue` exists for shape
 * fidelity only — buildPatchBody reads live values from its `current`
 * argument, never from the drift entry.
 */
function drift(
  propertyName: string,
  desiredValue: unknown,
  currentValue: unknown = undefined,
): DriftedProperty {
  return { propertyName, desiredValue, currentValue };
}

describe("buildPatchBody — projection & sibling preservation", () => {
  it("returns an empty body when no drifts are selected", () => {
    expect(buildPatchBody({ a: 1 }, { a: 0 }, [])).toEqual({});
  });

  it("merges a single selected leaf onto the full current subtree, preserving unselected siblings", () => {
    const desired = {
      defaultUserRolePermissions: {
        allowedToCreateApps: false,
        allowedToCreateSecurityGroups: false, // also drifted, but NOT selected
      },
    };
    const current = {
      defaultUserRolePermissions: {
        allowedToCreateApps: true,
        allowedToCreateSecurityGroups: true,
        allowedToReadOtherUsers: true, // live sibling not declared in desired
      },
    };
    const body = buildPatchBody(desired, current, [
      drift("defaultUserRolePermissions.allowedToCreateApps", false, true),
    ]);
    expect(body).toEqual({
      defaultUserRolePermissions: {
        allowedToCreateApps: false, // selected leaf → desired value
        allowedToCreateSecurityGroups: true, // unselected drifted sibling → keeps CURRENT value
        allowedToReadOtherUsers: true, // undeclared live sibling → preserved
      },
    });
  });

  it("projects multiple selected leaves under the same top-level key", () => {
    const desired = { perms: { a: 1, b: 2, c: 3 } };
    const current = { perms: { a: 0, b: 0, c: 0, keep: "live" } };
    const body = buildPatchBody(desired, current, [
      drift("perms.a", 1, 0),
      drift("perms.c", 3, 0),
    ]);
    expect(body).toEqual({ perms: { a: 1, b: 0, c: 3, keep: "live" } });
  });

  it("includes only top-level keys that contain a selected drift", () => {
    const desired = { alpha: { x: 1 }, beta: { y: 2 } };
    const current = { alpha: { x: 0 }, beta: { y: 0 } };
    const body = buildPatchBody(desired, current, [drift("alpha.x", 1, 0)]);
    // beta is drifted too, but not selected — it must be absent entirely.
    expect(body).toEqual({ alpha: { x: 1 } });
    expect(body).not.toHaveProperty("beta");
  });

  it("preserves siblings at every level of a deeply nested path", () => {
    const desired = { a: { b: { c: 1 } } };
    const current = {
      a: { b: { c: 0, keepInner: "x" }, keepOuter: "y" },
      untouched: true,
    };
    const body = buildPatchBody(desired, current, [drift("a.b.c", 1, 0)]);
    expect(body).toEqual({
      a: { b: { c: 1, keepInner: "x" }, keepOuter: "y" },
    });
  });

  it("carries a top-level scalar drift verbatim", () => {
    const body = buildPatchBody(
      { allowInvitesFrom: "none" },
      { allowInvitesFrom: "everyone" },
      [drift("allowInvitesFrom", "none", "everyone")],
    );
    expect(body).toEqual({ allowInvitesFrom: "none" });
  });
});

describe("buildPatchBody — missing/mismatched parents and arrays", () => {
  it("sends only the sparse selected projection when current lacks the parent object", () => {
    // Characterization: when the live state has no `perms` subtree at all,
    // the body carries ONLY the selected leaves — declared-but-unselected
    // desired siblings (b) are NOT included.
    const desired = { perms: { a: 1, b: 2 } };
    const body = buildPatchBody(desired, { other: true }, [drift("perms.a", 1)]);
    expect(body).toEqual({ perms: { a: 1 } });
  });

  it("treats a null or non-object current value like a missing parent", () => {
    const desired = { perms: { a: 1 } };
    expect(
      buildPatchBody(desired, { perms: null }, [drift("perms.a", 1)]),
    ).toEqual({ perms: { a: 1 } });
    expect(
      buildPatchBody(desired, { perms: "corrupt" }, [drift("perms.a", 1)]),
    ).toEqual({ perms: { a: 1 } });
  });

  it("replaces array leaves wholesale while preserving object siblings", () => {
    const desired = { policy: { includeTargets: [{ id: "all" }], enabled: true } };
    const current = {
      policy: { includeTargets: [{ id: "none" }, { id: "x" }], enabled: true, extra: 1 },
    };
    const body = buildPatchBody(desired, current, [
      drift("policy.includeTargets", [{ id: "all" }]),
    ]);
    expect(body).toEqual({
      policy: { includeTargets: [{ id: "all" }], enabled: true, extra: 1 },
    });
  });

  it("carries a top-level array drift verbatim", () => {
    const body = buildPatchBody(
      { blockedDomains: ["evil.example"] },
      { blockedDomains: [] },
      [drift("blockedDomains", ["evil.example"], [])],
    );
    expect(body).toEqual({ blockedDomains: ["evil.example"] });
  });

  it("skips drifts whose top-level key is not declared in desired", () => {
    // Defensive path: a diff entry targeting an undeclared key is dropped.
    const body = buildPatchBody({ known: 1 }, { known: 0, rogue: 0 }, [
      drift("known", 1, 0),
      drift("rogue.x", 5),
    ]);
    expect(body).toEqual({ known: 1 });
  });

  it("does not mutate its desired or current inputs", () => {
    const desired = { perms: { a: 1, b: 2 } };
    const current = { perms: { a: 0, keep: true } };
    const desiredSnapshot = structuredClone(desired);
    const currentSnapshot = structuredClone(current);
    buildPatchBody(desired, current, [drift("perms.a", 1, 0)]);
    expect(desired).toStrictEqual(desiredSnapshot);
    expect(current).toStrictEqual(currentSnapshot);
  });
});

// Resources without writeScopes are verify-only by design.
describe("isResourceWritable", () => {
  it("returns false for undefined or empty writeScopes", () => {
    expect(isResourceWritable(undefined)).toBe(false);
    expect(isResourceWritable([])).toBe(false);
  });

  it("returns true when at least one write scope is declared", () => {
    expect(isResourceWritable(["Policy.ReadWrite.Authorization"])).toBe(true);
  });

  it("sends the admin to the admin center only for a setting it shows", () => {
    expect(verifyOnlyReason({ portalUrl: "https://entra.microsoft.com/" })).toContain("in the Microsoft Entra admin center");
    expect(verifyOnlyReason({})).toContain("with Microsoft Graph PowerShell");
  });
});
