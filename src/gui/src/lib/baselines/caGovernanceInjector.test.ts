import { describe, it, expect } from "vitest";
import { applyCaGovernanceToPosture, caGovernanceHold } from "@/lib/baselines/caGovernanceInjector";
import type { BaselinePosture, BaselineResource } from "@/types/baselines";
import type { CaGovernanceCheck } from "@/types/baselines";

function caResource(check: CaGovernanceCheck): BaselineResource {
  return {
    displayName: `CA ${check}`,
    // All three CA checks share one endpoint on purpose — that is
    // exactly why they cannot ride the endpoint-keyed override merger.
    graphEndpoint: "/identity/conditionalAccess/policies",
    kind: "aggregate-tier-compliance",
    aggregateCheck: { type: "ca-governance", check },
    readScopes: ["Policy.Read.All"],
    resourceType: `microsoft.entra.ca${check}`,
    desired: {},
  };
}

function otherResource(): BaselineResource {
  return {
    displayName: "Tenant Authorization Policy",
    graphEndpoint: "/policies/authorizationPolicy",
    readScopes: ["Policy.Read.All"],
    resourceType: "microsoft.entra.authorizationPolicy",
    desired: { blockMsolPowerShell: true },
  };
}

function posture(resources: BaselineResource[]): BaselinePosture {
  return {
    id: "tenant-defined",
    displayName: "Tenant-defined",
    style: "restrictive",
    summary: "",
    rationale: "",
    references: [],
    resources,
  };
}

describe("applyCaGovernanceToPosture", () => {
  it("writes the config onto every CA governance resource", () => {
    const input = posture([
      caResource("naming"),
      caResource("break-glass"),
      caResource("snapshot"),
    ]);
    const out = applyCaGovernanceToPosture(input, {
      breakGlassUserIds: ["bg-1"],
    });
    // All three share one graphEndpoint; the endpoint-keyed override
    // merger would skip them, which is why this injector exists.
    expect(out.resources).toHaveLength(3);
    for (const r of out.resources) {
      expect(r.desired.breakGlassUserIds).toEqual(["bg-1"]);
    }
  });

  it("leaves non-CA resources untouched", () => {
    const other = otherResource();
    const out = applyCaGovernanceToPosture(posture([other, caResource("naming")]), {
      breakGlassUserIds: ["bg-1"],
    });
    expect(out.resources[0]).toBe(other);
    expect(out.resources[0].desired).toEqual({ blockMsolPowerShell: true });
  });

  it("returns the posture unchanged when nothing is configured", () => {
    const input = posture([caResource("naming")]);
    expect(applyCaGovernanceToPosture(input, undefined)).toBe(input);
    expect(applyCaGovernanceToPosture(input, {})).toBe(input);
  });

  it("returns a posture with no CA resources unchanged", () => {
    // Every other category runs through this injector too, so the
    // no-op path has to stay free.
    const input = posture([otherResource()]);
    expect(
      applyCaGovernanceToPosture(input, { breakGlassUserIds: ["bg-1"] }),
    ).toBe(input);
  });

  it("does not mutate the catalog posture it was given", () => {
    const input = posture([caResource("naming")]);
    applyCaGovernanceToPosture(input, { breakGlassUserIds: ["bg-1"] });
    // The catalog is a module-level const shared by every tenant — a
    // mutation here would leak one tenant's config into all of them.
    expect(input.resources[0].desired).toEqual({});
  });

  it("merges alongside values already in desired", () => {
    const resource = caResource("naming");
    resource.desired = { keepMe: true };
    const out = applyCaGovernanceToPosture(posture([resource]), {
      breakGlassUserIds: ["bg-1"],
    });
    expect(out.resources[0].desired).toEqual({
      keepMe: true,
      breakGlassUserIds: ["bg-1"],
    });
  });
});

describe("caGovernanceHold", () => {
  it("holds while reading and once unreadable, naming the backend's reason", () => {
    expect(caGovernanceHold({ known: false, isLoading: true, error: null })).toMatch(/^Reading/);
    const refused = caGovernanceHold({
      known: false,
      isLoading: false,
      error: new Error("This needs the IDemFlow Operator role. If you were just added, sign out and back in."),
    });
    expect(refused).toMatch(/^CA governance unreadable/);
    expect(refused).toMatch(/sign out and back in\.$/);
  });

  it("lets the checks run once the store is read", () => {
    // `known` wins over a stale error: a refetch that failed before the
    // successful one must not keep the checks held.
    expect(caGovernanceHold({ known: true, isLoading: false, error: new Error("old") })).toBeNull();
  });
});
