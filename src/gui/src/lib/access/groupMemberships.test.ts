import { describe, it, expect } from "vitest";
import { buildGroupMembershipRows } from "@/lib/access/groupMemberships";
import type { RawMemberGroup } from "@/lib/access/groupMemberships";

/** One raw group with sensible defaults, so each test fills only what it exercises. */
function group(partial: Partial<RawMemberGroup> & { id: string }): RawMemberGroup {
  return { displayName: partial.id, ...partial };
}

describe("buildGroupMembershipRows", () => {
  it("classifies category the same three ways the ownership plane does", () => {
    const rows = buildGroupMembershipRows([
      group({ id: "m365", groupTypes: ["Unified"] }),
      group({ id: "sec", securityEnabled: true }),
      group({ id: "dist" }),
    ]);
    expect(rows.map((r) => [r.id, r.category])).toEqual([
      ["dist", "Distribution"],
      ["m365", "Microsoft 365"],
      ["sec", "Security"],
    ]);
  });

  it("flags a role-assignable group", () => {
    const [row] = buildGroupMembershipRows([
      group({ id: "g", securityEnabled: true, isAssignableToRole: true }),
    ]);
    expect(row.isAssignableToRole).toBe(true);
  });

  it("flags dynamic membership independently of category", () => {
    const [row] = buildGroupMembershipRows([
      group({ id: "g", groupTypes: ["Unified", "DynamicMembership"] }),
    ]);
    expect(row.category).toBe("Microsoft 365");
    expect(row.isDynamic).toBe(true);
  });

  it("flags on-prem synced groups", () => {
    const [row] = buildGroupMembershipRows([
      group({ id: "g", securityEnabled: true, onPremisesSyncEnabled: true }),
    ]);
    expect(row.isOnPremSynced).toBe(true);
  });

  it("defaults every flag to false when the fields are absent or null", () => {
    const [row] = buildGroupMembershipRows([
      group({ id: "g", groupTypes: null, isAssignableToRole: null, onPremisesSyncEnabled: null }),
    ]);
    expect([row.isAssignableToRole, row.isDynamic, row.isOnPremSynced]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("labels a nameless group by its id rather than showing nothing", () => {
    const [row] = buildGroupMembershipRows([
      group({ id: "guid-1", displayName: "   " }),
    ]);
    expect(row.displayName).toBe("guid-1");
    expect(row.id).toBe("guid-1");
  });

  it("orders by display name", () => {
    const rows = buildGroupMembershipRows([
      group({ id: "z", displayName: "ZZZ" }),
      group({ id: "a", displayName: "AAA" }),
      group({ id: "m", displayName: "MMM" }),
    ]);
    expect(rows.map((r) => r.displayName)).toEqual(["AAA", "MMM", "ZZZ"]);
  });
});
