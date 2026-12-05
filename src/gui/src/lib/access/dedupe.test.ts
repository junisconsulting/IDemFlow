import { describe, it, expect } from "vitest";
import { suppressActivatedEligibles } from "@/lib/access/dedupe";
import type { AccessAssignment } from "@/types/access";

/** Minimal AccessAssignment factory for the fields the dedupe keys on. */
function a(
  partial: Pick<AccessAssignment, "roleId" | "scopeId" | "state" | "via"> &
    Partial<AccessAssignment>,
): AccessAssignment {
  return {
    key: `${partial.roleId}-${partial.state}-${Math.abs(0)}`,
    plane: "entra",
    roleName: partial.roleId,
    scopeLevel: "tenant",
    scopeName: undefined,
    tier: null,
    ...partial,
  } as AccessAssignment;
}

const direct = { kind: "direct" } as const;

describe("suppressActivatedEligibles", () => {
  it("drops the eligible row when the same role is PIM-active on the same path", () => {
    const out = suppressActivatedEligibles([
      a({ roleId: "r1", scopeId: "/", state: "active-pim", via: direct }),
      a({ roleId: "r1", scopeId: "/", state: "eligible", via: direct }),
    ]);
    expect(out.map((x) => x.state)).toEqual(["active-pim"]);
  });

  it("also drops eligible when the role is permanently active on the same path", () => {
    const out = suppressActivatedEligibles([
      a({ roleId: "r1", scopeId: "/", state: "active-permanent", via: direct }),
      a({ roleId: "r1", scopeId: "/", state: "eligible", via: direct }),
    ]);
    expect(out.map((x) => x.state)).toEqual(["active-permanent"]);
  });

  it("keeps a standalone eligible row (no active counterpart)", () => {
    const out = suppressActivatedEligibles([
      a({ roleId: "r2", scopeId: "/", state: "eligible", via: direct }),
    ]);
    expect(out).toHaveLength(1);
  });

  it("keeps eligible when active is on a DIFFERENT path (different group)", () => {
    const out = suppressActivatedEligibles([
      a({
        roleId: "r1",
        scopeId: "/",
        state: "active-pim",
        via: { kind: "group", groupId: "gA", groupName: "A" },
      }),
      a({
        roleId: "r1",
        scopeId: "/",
        state: "eligible",
        via: { kind: "group", groupId: "gB", groupName: "B" },
      }),
    ]);
    expect(out).toHaveLength(2);
  });

  it("keeps eligible when active is on a different SCOPE", () => {
    const out = suppressActivatedEligibles([
      a({ roleId: "r1", scopeId: "/au1", state: "active-pim", via: direct }),
      a({ roleId: "r1", scopeId: "/", state: "eligible", via: direct }),
    ]);
    expect(out).toHaveLength(2);
  });
});
