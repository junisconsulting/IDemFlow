import { describe, it, expect } from "vitest";
import {
  buildSharePointRows,
  isUnifiedGroup,
} from "@/lib/access/sharePointAccess";
import type {
  ConnectedSite,
  SharePointGroup,
  SharePointInput,
} from "@/lib/access/sharePointAccess";
import type { AccessAssignment } from "@/types/access";

const SHAREPOINT_ADMIN = "f28a1f50-f6e7-4571-818b-6a12f2af6b6c";
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";

/** A Unified group, the only kind with a connected site. */
function m365(id: string, displayName: string): SharePointGroup {
  return { id, displayName, groupTypes: ["Unified"] };
}

function site(id: string, displayName: string, webUrl?: string): ConnectedSite {
  return { id, displayName, webUrl: webUrl ?? `https://c.sharepoint.com/${id}` };
}

/** An Entra row, defaulting to the shape the admin derivation looks for. */
function entraRow(partial: Partial<AccessAssignment> = {}): AccessAssignment {
  return {
    key: "entra-active:1",
    plane: "entra",
    roleId: SHAREPOINT_ADMIN,
    roleName: "SharePoint Administrator",
    scopeLevel: "tenant",
    scopeId: "/",
    via: { kind: "direct" },
    state: "active-permanent",
    tier: "t1",
    ...partial,
  };
}

function input(partial: Partial<SharePointInput> = {}): SharePointInput {
  return {
    entra: [],
    memberGroups: [],
    ownedGroups: [],
    siteByGroupId: new Map(),
    unreadableGroupIds: new Set(),
    ...partial,
  };
}

describe("isUnifiedGroup", () => {
  it("accepts only Microsoft 365 groups — security groups have no site", () => {
    expect(isUnifiedGroup(m365("g1", "Team"))).toBe(true);
    expect(isUnifiedGroup({ id: "g2", groupTypes: [] })).toBe(false);
    expect(isUnifiedGroup({ id: "g3" })).toBe(false);
  });
});

describe("buildSharePointRows — admin rows", () => {
  it("derives a tenant row from a SharePoint Administrator assignment", () => {
    const [row] = buildSharePointRows(input({ entra: [entraRow()] }));
    expect(row.plane).toBe("sharepoint");
    expect(row.roleName).toBe("SharePoint Administrator");
    expect(row.scopeLevel).toBe("tenant");
    expect(row.tier).toBe("t1");
  });

  it("counts Global Administrator too — it can grant itself SharePoint", () => {
    const rows = buildSharePointRows(
      input({
        entra: [
          entraRow({ roleId: GLOBAL_ADMIN, roleName: "Global Administrator" }),
        ],
      }),
    );
    expect(rows.map((r) => r.roleName)).toEqual(["Global Administrator"]);
  });

  it("keeps a PIM-eligible role eligible instead of inventing standing access", () => {
    const [row] = buildSharePointRows(
      input({ entra: [entraRow({ state: "eligible" })] }),
    );
    expect(row.state).toBe("eligible");
  });

  it("carries the via-group path through from the Entra row", () => {
    const [row] = buildSharePointRows(
      input({
        entra: [
          entraRow({
            via: { kind: "group", groupId: "g9", groupName: "grp-spo-projecthub-member" },
          }),
        ],
      }),
    );
    expect(row.via).toEqual({
      kind: "group",
      groupId: "g9",
      groupName: "grp-spo-projecthub-member",
    });
  });

  it("ignores an AU-scoped assignment — it grants nothing across SharePoint", () => {
    const rows = buildSharePointRows(
      input({
        entra: [entraRow({ scopeLevel: "administrativeUnit", scopeId: "au-1" })],
      }),
    );
    expect(rows).toEqual([]);
  });

  it("ignores directory roles without SharePoint reach", () => {
    const rows = buildSharePointRows(
      input({
        entra: [
          entraRow({ roleId: "fe930be7-5e62-47db-91af-98c3a49a38b1", roleName: "User Administrator" }),
        ],
      }),
    );
    expect(rows).toEqual([]);
  });
});

describe("buildSharePointRows — site rows", () => {
  it("maps membership to Edit and ownership to Full Control", () => {
    const rows = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Marketing")],
        ownedGroups: [m365("g2", "Finance")],
        siteByGroupId: new Map([
          ["g1", site("s1", "Marketing")],
          ["g2", site("s2", "Finance")],
        ]),
      }),
    );
    expect(rows.map((r) => [r.scopeName, r.roleName])).toEqual([
      ["Finance", "Site Owner (Full Control)"],
      ["Marketing", "Site Member (Edit)"],
    ]);
  });

  it("emits ONE row with Owner when the user both owns and belongs", () => {
    const rows = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Team")],
        ownedGroups: [m365("g1", "Team")],
        siteByGroupId: new Map([["g1", site("s1", "Team")]]),
      }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].roleName).toBe("Site Owner (Full Control)");
  });

  it("reports the permission as held via the group, never as direct", () => {
    const [row] = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Team")],
        siteByGroupId: new Map([["g1", site("s1", "Team")]]),
      }),
    );
    expect(row.via).toEqual({
      kind: "group",
      groupId: "g1",
      groupName: "Team",
    });
  });

  it("skips a group whose site was never provisioned", () => {
    const rows = buildSharePointRows(
      input({ memberGroups: [m365("g1", "Team")], siteByGroupId: new Map() }),
    );
    expect(rows).toEqual([]);
  });

  it("keeps the row when the site exists but the ADMIN may not read it", () => {
    // The ordinary case when analyzing somebody else: delegated Sites.Read.All
    // is intersected with the signed-in admin's own access, so a private group
    // site answers 403. The analyzed user's membership already proves the
    // access — dropping the row here would under-report, which is the failure
    // mode that matters in a security tool.
    const [row] = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Team Alpha")],
        siteByGroupId: new Map(),
        unreadableGroupIds: new Set(["g1"]),
      }),
    );
    expect(row.roleName).toBe("Site Member (Edit)");
    // Name and link degrade to the group's; the access itself does not.
    expect(row.scopeName).toBe("Team Alpha");
    expect(row.scopeId).toBe("g1");
    expect(row.scopeUrl).toBeUndefined();
  });

  it("still reports an unreadable site as Owner when the user owns the group", () => {
    const [row] = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Team")],
        ownedGroups: [m365("g1", "Team")],
        unreadableGroupIds: new Set(["g1"]),
      }),
    );
    expect(row.roleName).toBe("Site Owner (Full Control)");
  });

  it("prefers the real site over the fallback if both are somehow present", () => {
    const [row] = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Group Name")],
        siteByGroupId: new Map([["g1", site("s1", "Real Site Name")]]),
        unreadableGroupIds: new Set(["g1"]),
      }),
    );
    expect(row.scopeName).toBe("Real Site Name");
    expect(row.scopeId).toBe("s1");
  });

  it("does not resurrect a security group just because it is unreadable", () => {
    const rows = buildSharePointRows(
      input({
        memberGroups: [{ id: "g1", displayName: "grp-spo-projecthub-visitor", groupTypes: [] }],
        unreadableGroupIds: new Set(["g1"]),
      }),
    );
    expect(rows).toEqual([]);
  });

  it("skips security groups — they carry no connected site", () => {
    const rows = buildSharePointRows(
      input({
        memberGroups: [{ id: "g1", displayName: "grp-spo-projecthub-visitor", groupTypes: [] }],
        siteByGroupId: new Map([["g1", site("s1", "Should not appear")]]),
      }),
    );
    expect(rows).toEqual([]);
  });

  it("exposes the site url so the scope can be opened, not just read", () => {
    const [row] = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Team")],
        siteByGroupId: new Map([
          ["g1", site("s1", "Team", "https://c.sharepoint.com/sites/team")],
        ]),
      }),
    );
    expect(row.scopeUrl).toBe("https://c.sharepoint.com/sites/team");
  });

  it("falls back to the group name when the site has no title", () => {
    const [row] = buildSharePointRows(
      input({
        memberGroups: [m365("g1", "Team Alpha")],
        siteByGroupId: new Map([["g1", { id: "s1" }]]),
      }),
    );
    expect(row.scopeName).toBe("Team Alpha");
  });
});
