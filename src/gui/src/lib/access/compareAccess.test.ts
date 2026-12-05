import { describe, it, expect } from "vitest";
import {
  compareAccessPlane,
  compareMemberships,
  comparePermissions,
} from "@/lib/access/compareAccess";
import type {
  AccessAssignment,
  AccessVia,
  AppPermissionGrant,
  GroupMembership,
} from "@/types/access";

/** One assignment with sensible defaults, so each test fills only what it exercises. */
function assign(
  partial: Partial<AccessAssignment> & { roleId: string },
): AccessAssignment {
  return {
    key: partial.roleId,
    plane: "entra",
    roleName: partial.roleId,
    scopeLevel: "tenant",
    scopeId: "/",
    via: { kind: "direct" } as AccessVia,
    state: "active-permanent",
    tier: null,
    ...partial,
  };
}

/** One membership with sensible defaults. */
function mem(partial: Partial<GroupMembership> & { id: string }): GroupMembership {
  return {
    key: `group:${partial.id}`,
    displayName: partial.id,
    category: "Security",
    isAssignableToRole: false,
    isDynamic: false,
    isOnPremSynced: false,
    ...partial,
  };
}

describe("compareAccessPlane", () => {
  it("marks a grant only A holds as only-a (A set, B null)", () => {
    const rows = compareAccessPlane([assign({ roleId: "r1" })], []);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("only-a");
    expect(rows[0].a?.roleId).toBe("r1");
    expect(rows[0].b).toBeNull();
  });

  it("marks a grant only B holds as only-b (A null, B set)", () => {
    const rows = compareAccessPlane([], [assign({ roleId: "r1" })]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("only-b");
    expect(rows[0].a).toBeNull();
    expect(rows[0].b?.roleId).toBe("r1");
  });

  it("merges an identical grant into one both row", () => {
    const rows = compareAccessPlane(
      [assign({ roleId: "r1" })],
      [assign({ roleId: "r1" })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("both");
  });

  it("marks the same grant with differing state as changed", () => {
    const rows = compareAccessPlane(
      [assign({ roleId: "r1", state: "active-permanent" })],
      [assign({ roleId: "r1", state: "eligible" })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("changed");
    expect(rows[0].a?.state).toBe("active-permanent");
    expect(rows[0].b?.state).toBe("eligible");
  });

  it("treats direct vs via-group as two different grants, not a match", () => {
    // Same role and scope, but A holds it directly and B via a group — a real
    // path difference, so two rows rather than a collapsed both.
    const rows = compareAccessPlane(
      [assign({ roleId: "r1", via: { kind: "direct" } })],
      [
        assign({
          roleId: "r1",
          via: { kind: "group", groupId: "g1", groupName: "Group 1" },
        }),
      ],
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.status).sort()).toEqual(["only-a", "only-b"]);
  });

  it("sorts differences ahead of shared rows even when the name sorts later", () => {
    const rows = compareAccessPlane(
      [assign({ roleId: "AAShared" }), assign({ roleId: "ZZDiff" })],
      [assign({ roleId: "AAShared" })],
    );
    // ZZDiff (only-a) must lead despite sorting after AAShared alphabetically.
    expect(rows.map((r) => [r.a?.roleId, r.status])).toEqual([
      ["ZZDiff", "only-a"],
      ["AAShared", "both"],
    ]);
  });
});

describe("compareMemberships", () => {
  it("classifies presence as only-a / only-b / both", () => {
    const rows = compareMemberships(
      [mem({ id: "shared" }), mem({ id: "onlyA" })],
      [mem({ id: "shared" }), mem({ id: "onlyB" })],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.key, r.status]));
    expect(byId).toEqual({ shared: "both", onlyA: "only-a", onlyB: "only-b" });
  });

  it("carries the group and its flags through on the row", () => {
    const [row] = compareMemberships(
      [mem({ id: "g", displayName: "Admins", isAssignableToRole: true })],
      [],
    );
    expect(row.group.displayName).toBe("Admins");
    expect(row.group.isAssignableToRole).toBe(true);
    expect([row.inA, row.inB]).toEqual([true, false]);
  });

  it("sorts differences ahead of shared memberships", () => {
    const rows = compareMemberships(
      [mem({ id: "a", displayName: "AAA" }), mem({ id: "z", displayName: "ZZZ" })],
      [mem({ id: "a", displayName: "AAA" })],
    );
    // ZZZ (only-a) leads despite sorting after AAA.
    expect(rows.map((r) => [r.group.displayName, r.status])).toEqual([
      ["ZZZ", "only-a"],
      ["AAA", "both"],
    ]);
  });
});

describe("comparePermissions", () => {
  const perm = (
    over: Partial<AppPermissionGrant> = {},
  ): AppPermissionGrant => ({
    key: "k",
    permissionType: "application",
    permission: "Mail.Read",
    resourceId: "sp-graph",
    resourceDisplayName: "Microsoft Graph",
    tier: "t2",
    ...over,
  });

  it("marks a permission only one side holds", () => {
    const rows = comparePermissions([perm()], []);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("only-a");
    expect(rows[0].b).toBeNull();
  });

  it("marks an identical grant as both", () => {
    const rows = comparePermissions([perm()], [perm()]);
    expect(rows[0].status).toBe("both");
  });

  it("treats the same permission on a different resource as a separate grant", () => {
    // appRoleId is only unique within its resource, so Mail.Read on two
    // different APIs is genuinely two different permissions.
    const rows = comparePermissions(
      [perm()],
      [perm({ resourceId: "sp-other", resourceDisplayName: "Other API" })],
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.status).sort()).toEqual(["only-a", "only-b"]);
  });

  it("separates an application permission from a delegated one of the same name", () => {
    const rows = comparePermissions(
      [perm({ permissionType: "application" })],
      [perm({ permissionType: "delegated", tier: null })],
    );
    expect(rows).toHaveLength(2);
  });

  it("marks differing consent breadth as changed, not as two rows", () => {
    // Both "have" Mail.Read delegated, but tenant-wide versus per-user is a
    // real difference in exposure — the point of comparing two applications.
    const rows = comparePermissions(
      [perm({ permissionType: "delegated", consentType: "AllPrincipals" })],
      [perm({ permissionType: "delegated", consentType: "Principal" })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("changed");
    expect(rows[0].a?.consentType).toBe("AllPrincipals");
    expect(rows[0].b?.consentType).toBe("Principal");
  });

  it("sorts differences before shared rows", () => {
    const rows = comparePermissions(
      [perm({ permission: "Zzz.Read" }), perm({ permission: "Aaa.Read" })],
      [perm({ permission: "Aaa.Read" })],
    );
    expect(rows[0].status).toBe("only-a");
    expect(rows[0].a?.permission).toBe("Zzz.Read");
  });

  it("returns nothing when neither side holds any permission", () => {
    expect(comparePermissions([], [])).toEqual([]);
  });
});
