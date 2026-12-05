import { describe, it, expect } from "vitest";
import { buildDefenderRows } from "@/lib/access/defenderAccess";
import type { RawDefenderAssignment } from "@/lib/access/defenderAccess";

/** One raw assignment with sensible defaults (unscoped, no principals). */
function assignment(
  p: Partial<RawDefenderAssignment> & { roleDefinitionId: string },
): RawDefenderAssignment {
  return { principalIds: [], appScopeIds: ["/"], directoryScopeIds: [], ...p };
}

const USER = "user-1";
const roleNames = new Map([["role-sec", "Security Reader"]]);
const groups = new Map([["grp-1", "SOC Analysts"]]);

describe("buildDefenderRows", () => {
  it("emits a Direct row when the user is a direct principal", () => {
    const rows = buildDefenderRows(
      [assignment({ roleDefinitionId: "role-sec", principalIds: [USER] })],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].roleName).toBe("Security Reader");
    expect(rows[0].via).toEqual({ kind: "direct" });
    expect(rows[0].plane).toBe("defender");
    expect(rows[0].state).toBe("active-permanent");
    expect(rows[0].tier).toBeNull();
  });

  it("emits a via-group row (named) when a role is assigned to the user's group", () => {
    const rows = buildDefenderRows(
      [assignment({ roleDefinitionId: "role-sec", principalIds: ["grp-1"] })],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].via).toEqual({
      kind: "group",
      groupId: "grp-1",
      groupName: "SOC Analysts",
    });
  });

  it("skips assignments the user neither holds directly nor via a group", () => {
    const rows = buildDefenderRows(
      [
        assignment({
          roleDefinitionId: "role-sec",
          principalIds: ["someone-else", "grp-other"],
        }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toEqual([]);
  });

  it("emits both a direct and a via-group row when both paths apply", () => {
    const rows = buildDefenderRows(
      [
        assignment({
          roleDefinitionId: "role-sec",
          principalIds: [USER, "grp-1"],
        }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(rows.map((r) => r.via.kind).sort()).toEqual(["direct", "group"]);
  });

  it("reads an unscoped assignment as tenant scope and a workload scope as other", () => {
    const [unscoped] = buildDefenderRows(
      [assignment({ roleDefinitionId: "role-sec", principalIds: [USER] })],
      roleNames,
      groups,
      USER,
    );
    expect(unscoped.scopeLevel).toBe("tenant");
    expect(unscoped.scopeName).toBeUndefined();

    const [scoped] = buildDefenderRows(
      [
        assignment({
          roleDefinitionId: "role-sec",
          principalIds: [USER],
          appScopeIds: ["Mdi"],
        }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(scoped.scopeLevel).toBe("other");
    expect(scoped.scopeName).toBe("Defender for Identity");
  });

  it("falls back to the role definition id when the name is unknown", () => {
    const [row] = buildDefenderRows(
      [assignment({ roleDefinitionId: "role-custom", principalIds: [USER] })],
      roleNames,
      groups,
      USER,
    );
    expect(row.roleName).toBe("role-custom");
  });

  it("orders rows by role name", () => {
    const names = new Map([
      ["r-z", "Zebra role"],
      ["r-a", "Alpha role"],
    ]);
    const rows = buildDefenderRows(
      [
        assignment({ roleDefinitionId: "r-z", principalIds: [USER] }),
        assignment({ roleDefinitionId: "r-a", principalIds: [USER] }),
      ],
      names,
      groups,
      USER,
    );
    expect(rows.map((r) => r.roleName)).toEqual(["Alpha role", "Zebra role"]);
  });

  it("collapses duplicate assignments to the same role/scope/path", () => {
    const rows = buildDefenderRows(
      [
        assignment({ roleDefinitionId: "role-sec", principalIds: [USER] }),
        assignment({ roleDefinitionId: "role-sec", principalIds: [USER] }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toHaveLength(1);
  });
});
