/**
 * Characterization tests for the posture override layer
 * (src/lib/baselines/postureOverrides.ts) — sparse admin customisations
 * deep-merged onto the shipped recommendation.
 *
 * Only the pure functions are tested (applyOverridesToPosture,
 * diffAgainstRecommendation, countOverrideLeaves); persistence and the
 * React hook layer are out of scope. Fixtures are minimal hand-built
 * postures — independent of the real POSTURE_CATALOG.
 */

import { describe, it, expect } from "vitest";
import {
  applyOverridesToPosture,
  countOverrideLeaves,
  diffAgainstRecommendation,
} from "@/lib/baselines/postureOverrides";
import type { PostureOverrides } from "@/lib/baselines/postureOverrides";
import type { BaselinePosture, BaselineResource } from "@/types/baselines";

/**
 * Minimal Graph-shaped resource fixture. Fields not under test carry
 * throwaway values; `desired` has a flat leaf plus a nested subtree so
 * merge behavior at both depths is observable.
 */
function makeResource(partial: Partial<BaselineResource> = {}): BaselineResource {
  return {
    displayName: "Test resource",
    graphEndpoint: "/policies/testPolicy",
    readScopes: ["Policy.Read.All"],
    resourceType: "microsoft.entra.testPolicy",
    desired: {
      enabled: true,
      settings: { lockoutThreshold: 10, lockoutDurationInSeconds: 60 },
    },
    ...partial,
  };
}

/** Minimal posture wrapping the given resources. */
function makePosture(resources: BaselineResource[]): BaselinePosture {
  return {
    id: "test-posture",
    displayName: "Test posture",
    summary: "Fixture posture",
    style: "balanced",
    rationale: "Fixture rationale",
    references: [],
    resources,
  };
}

describe("applyOverridesToPosture", () => {
  it("returns the posture unchanged (same reference) when overrides are undefined or empty", () => {
    const posture = makePosture([makeResource()]);
    expect(applyOverridesToPosture(posture, undefined)).toBe(posture);
    expect(applyOverridesToPosture(posture, {})).toBe(posture);
  });

  it("deep-merges a sparse override onto the matching resource's desired payload", () => {
    const posture = makePosture([
      makeResource({ graphEndpoint: "/policies/a" }),
      makeResource({ graphEndpoint: "/policies/b", desired: { enabled: false } }),
    ]);
    const overrides: PostureOverrides = {
      "/policies/a": { settings: { lockoutThreshold: 5 } },
    };
    const result = applyOverridesToPosture(posture, overrides);
    expect(result.resources[0].desired).toEqual({
      enabled: true, // untouched leaf keeps the recommendation value
      settings: { lockoutThreshold: 5, lockoutDurationInSeconds: 60 },
    });
    // Resource without an override passes through by reference.
    expect(result.resources[1]).toBe(posture.resources[1]);
  });

  it("never mutates the recommendation posture", () => {
    const posture = makePosture([makeResource()]);
    const snapshot = structuredClone(posture);
    applyOverridesToPosture(posture, {
      "/policies/testPolicy": { enabled: false },
    });
    expect(posture).toStrictEqual(snapshot);
  });

  it("leaves a resource unchanged when its override object is empty", () => {
    const posture = makePosture([makeResource()]);
    const result = applyOverridesToPosture(posture, { "/policies/testPolicy": {} });
    expect(result.resources[0]).toBe(posture.resources[0]);
  });

  it("ignores overrides that target an endpoint not declared in the posture", () => {
    const posture = makePosture([makeResource()]);
    const result = applyOverridesToPosture(posture, {
      "/policies/unknown": { enabled: false },
    });
    expect(result.resources[0]).toBe(posture.resources[0]);
  });

  it("skips overrides for endpoints shared by multiple resources (defensive backstop)", () => {
    // Two CA policies share one collection endpoint — applying an override
    // keyed by that endpoint would fan out to both, so it must be skipped.
    const shared = "/identity/conditionalAccess/policies";
    const posture = makePosture([
      makeResource({ displayName: "CA-T0-001", graphEndpoint: shared }),
      makeResource({ displayName: "CA-T0-002", graphEndpoint: shared }),
    ]);
    const result = applyOverridesToPosture(posture, { [shared]: { enabled: false } });
    expect(result.resources[0]).toBe(posture.resources[0]);
    expect(result.resources[1]).toBe(posture.resources[1]);
  });
});

describe("diffAgainstRecommendation", () => {
  it("returns an empty override when edited matches the recommendation", () => {
    const recommended = { enabled: true, settings: { threshold: 10 } };
    const edited = { enabled: true, settings: { threshold: 10 } };
    expect(diffAgainstRecommendation(edited, recommended)).toEqual({});
  });

  it("emits only the flat leaves that diverge", () => {
    const recommended = { enabled: true, mode: "enforce" };
    const edited = { enabled: false, mode: "enforce" };
    expect(diffAgainstRecommendation(edited, recommended)).toEqual({ enabled: false });
  });

  it("keeps nested overrides sparse — unchanged nested siblings are excluded", () => {
    const recommended = { settings: { threshold: 10, duration: 60 }, enabled: true };
    const edited = { settings: { threshold: 5, duration: 60 }, enabled: true };
    expect(diffAgainstRecommendation(edited, recommended)).toEqual({
      settings: { threshold: 5 },
    });
  });

  it("omits nested objects whose leaves all match", () => {
    const recommended = { settings: { threshold: 10 }, enabled: true };
    const edited = { settings: { threshold: 10 }, enabled: false };
    expect(diffAgainstRecommendation(edited, recommended)).toEqual({ enabled: false });
  });

  it("compares arrays as whole values", () => {
    const recommended = { targets: [{ id: "all" }] };
    expect(diffAgainstRecommendation({ targets: [{ id: "all" }] }, recommended)).toEqual({});
    expect(diffAgainstRecommendation({ targets: [{ id: "none" }] }, recommended)).toEqual({
      targets: [{ id: "none" }],
    });
  });

  it("does not report keys the admin removed from the edited payload (Phase A behavior)", () => {
    // The walk is driven by `edited` — dropping a key cannot disable
    // monitoring of that property; that is a deliberate Phase B feature.
    expect(diffAgainstRecommendation({}, { enabled: true })).toEqual({});
  });

  it("includes keys added in edited that the recommendation does not declare", () => {
    const out = diffAgainstRecommendation({ extra: 1, extraObj: { x: true } }, {});
    expect(out).toEqual({ extra: 1, extraObj: { x: true } });
  });
});

describe("countOverrideLeaves", () => {
  it("returns 0 for undefined or empty overrides", () => {
    expect(countOverrideLeaves(undefined)).toBe(0);
    expect(countOverrideLeaves({})).toBe(0);
  });

  it("counts every primitive leaf across all resource overrides", () => {
    const overrides: PostureOverrides = {
      "/policies/a": { enabled: false, settings: { threshold: 5, duration: 30 } },
      "/policies/b": { mode: "audit" },
    };
    expect(countOverrideLeaves(overrides)).toBe(4);
  });

  it("counts an array or null value as a single leaf", () => {
    expect(countOverrideLeaves({ "/a": { targets: [1, 2, 3], note: null } })).toBe(2);
  });

  it("contributes zero for an empty resource override", () => {
    expect(countOverrideLeaves({ "/a": {} })).toBe(0);
  });
});
