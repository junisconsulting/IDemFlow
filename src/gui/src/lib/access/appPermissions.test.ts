import { describe, it, expect } from "vitest";
import {
  buildAppPermissionRows,
  buildDelegatedGrantRows,
  NO_ROLE_LABEL,
} from "@/lib/access/appPermissions";
import type {
  RawAppRoleAssignment,
  RawOauth2PermissionGrant,
  ResourceInfo,
} from "@/lib/access/appPermissions";

const GRAPH_SP = "sp-graph";
const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const NO_ROLE_ID = "00000000-0000-0000-0000-000000000000";
/** RoleManagement.ReadWrite.Directory's appRole id: Tier 0 in the tier data. */
const T0_ROLE_ID = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
const SHAREPOINT_SP = "sp-sharepoint";

const resourceById = new Map<string, ResourceInfo>([
  [GRAPH_SP, { displayName: "Microsoft Graph", appId: GRAPH_APP_ID }],
  [SHAREPOINT_SP, { displayName: "Office 365 SharePoint Online", appId: "00000003-0000-0ff1-ce00-000000000000" }],
]);

/** resourceId -> appRoleId -> permission value */
const appRoleLookup = new Map<string, Map<string, string>>([
  [
    GRAPH_SP,
    new Map([
      ["role-mail-read", "Mail.Read"],
      [T0_ROLE_ID, "RoleManagement.ReadWrite.Directory"],
      ["role-user-read", "User.Read.All"],
    ]),
  ],
  [SHAREPOINT_SP, new Map([["role-sp", "Sites.FullControl.All"]])],
]);

function assignment(over: Partial<RawAppRoleAssignment>): RawAppRoleAssignment {
  return {
    id: "a1",
    appRoleId: "role-mail-read",
    resourceId: GRAPH_SP,
    ...over,
  };
}

describe("buildAppPermissionRows", () => {
  it("resolves appRoleId to the permission value through the per-resource lookup", () => {
    const [row] = buildAppPermissionRows(
      [assignment({})],
      appRoleLookup,
      resourceById,
    );
    expect(row).toMatchObject({
      permissionType: "application",
      permission: "Mail.Read",
      resourceDisplayName: "Microsoft Graph",
      resourceAppId: GRAPH_APP_ID,
    });
  });

  it("tiers a Microsoft Graph permission by its appRole id", () => {
    const [row] = buildAppPermissionRows(
      [assignment({ appRoleId: T0_ROLE_ID })],
      appRoleLookup,
      resourceById,
    );
    expect(row.permission).toBe("RoleManagement.ReadWrite.Directory");
    expect(row.tier).toBe("t0");
    // The id alone is enough: a name the lookup could not resolve still gets its tier.
    const [unnamed] = buildAppPermissionRows([assignment({ appRoleId: T0_ROLE_ID })], new Map(), resourceById);
    expect(unnamed.tier).toBe("t0");
  });

  it("leaves the same permission name on another API Unclassified", () => {
    const [row] = buildAppPermissionRows(
      [assignment({ appRoleId: "role-sp", resourceId: SHAREPOINT_SP })],
      appRoleLookup,
      resourceById,
    );
    // Tier 1 as Microsoft Graph's permission; SharePoint's is another permission.
    expect(row.permission).toBe("Sites.FullControl.All");
    expect(row.tier).toBeNull();
  });

  it("answers Unknown (undefined), never Unclassified, when the permission's API could not be read", () => {
    const [row] = buildAppPermissionRows([assignment({ appRoleId: T0_ROLE_ID, resourceId: "sp-unread" })], appRoleLookup, resourceById);
    expect(row.tier).toBeUndefined();
  });

  it("labels the all-zero role instead of showing a GUID, with no tier", () => {
    const [row] = buildAppPermissionRows(
      [assignment({ appRoleId: NO_ROLE_ID })],
      appRoleLookup,
      resourceById,
    );
    expect(row.permission).toBe(NO_ROLE_LABEL);
    expect(row.tier).toBeNull();
  });

  it("keeps an unresolvable appRoleId as a row rather than dropping it", () => {
    // Dropping it would read as "this permission was never granted" — the
    // assignment exists whether or not we can name it.
    const [row] = buildAppPermissionRows(
      [assignment({ appRoleId: "unknown-role" })],
      appRoleLookup,
      resourceById,
    );
    expect(row.permission).toBe("unknown-role");
    expect(row.tier).toBeNull();
  });

  it("falls back through resourceDisplayName then the object id", () => {
    const [withInline] = buildAppPermissionRows(
      [assignment({ resourceId: "sp-x", resourceDisplayName: "Some API" })],
      appRoleLookup,
      resourceById,
    );
    expect(withInline.resourceDisplayName).toBe("Some API");

    const [bare] = buildAppPermissionRows(
      [assignment({ resourceId: "sp-x" })],
      appRoleLookup,
      resourceById,
    );
    expect(bare.resourceDisplayName).toBe("sp-x");
  });

  it("keeps the same permission from two resources as two rows", () => {
    const rows = buildAppPermissionRows(
      [
        assignment({ id: "a1" }),
        assignment({ id: "a2", resourceId: "sp-y", resourceDisplayName: "Other" }),
      ],
      appRoleLookup,
      resourceById,
    );
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
  });

  it("sorts by resource then permission", () => {
    const rows = buildAppPermissionRows(
      [
        assignment({ id: "a1", appRoleId: "role-user-read" }),
        assignment({ id: "a2", appRoleId: "role-mail-read" }),
        assignment({ id: "a3", resourceId: "sp-a", resourceDisplayName: "A API" }),
      ],
      appRoleLookup,
      resourceById,
    );
    expect(rows.map((r) => r.resourceDisplayName)).toEqual([
      "A API",
      "Microsoft Graph",
      "Microsoft Graph",
    ]);
    expect(rows[1].permission).toBe("Mail.Read");
    expect(rows[2].permission).toBe("User.Read.All");
  });

  it("returns nothing for a principal with no assignments", () => {
    expect(buildAppPermissionRows([], appRoleLookup, resourceById)).toEqual([]);
  });
});

function grant(over: Partial<RawOauth2PermissionGrant>): RawOauth2PermissionGrant {
  return {
    id: "g1",
    clientId: "sp-client",
    resourceId: GRAPH_SP,
    consentType: "AllPrincipals",
    scope: "Mail.Read",
    ...over,
  };
}

describe("buildDelegatedGrantRows", () => {
  it("splits the space-separated scope string into one row per permission", () => {
    // `scope` is a single string, not a list — the single most common way to
    // get this wrong is to treat it as one value.
    const rows = buildDelegatedGrantRows(
      [grant({ scope: "Mail.Read User.Read Files.Read.All" })],
      resourceById,
    );
    expect(rows.map((r) => r.permission)).toEqual([
      "Files.Read.All",
      "Mail.Read",
      "User.Read",
    ]);
  });

  it("tolerates padded and multiply-spaced scope strings", () => {
    const rows = buildDelegatedGrantRows(
      [grant({ scope: "  Mail.Read   User.Read  " })],
      resourceById,
    );
    expect(rows.map((r) => r.permission)).toEqual(["Mail.Read", "User.Read"]);
  });

  it("produces no rows for an empty or missing scope", () => {
    expect(buildDelegatedGrantRows([grant({ scope: "" })], resourceById)).toEqual(
      [],
    );
    expect(
      buildDelegatedGrantRows([grant({ scope: null })], resourceById),
    ).toEqual([]);
    expect(
      buildDelegatedGrantRows([grant({ scope: "   " })], resourceById),
    ).toEqual([]);
  });

  it("marks a tenant-wide consent and carries no user count", () => {
    const [row] = buildDelegatedGrantRows([grant({})], resourceById);
    expect(row.consentType).toBe("AllPrincipals");
    expect(row.userCount).toBeUndefined();
    expect(row.tier).toBeNull();
  });

  it("collapses per-user consents into one row with a distinct-user count", () => {
    // Graph emits one grant object per (client, resource, user); a row per user
    // would be hundreds of lines of bare object ids.
    const rows = buildDelegatedGrantRows(
      [
        grant({ id: "g1", consentType: "Principal", principalId: "u1" }),
        grant({ id: "g2", consentType: "Principal", principalId: "u2" }),
        grant({ id: "g3", consentType: "Principal", principalId: "u2" }),
      ],
      resourceById,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ consentType: "Principal", userCount: 2 });
  });

  it("keeps tenant-wide and per-user consent of the same permission apart", () => {
    const rows = buildDelegatedGrantRows(
      [
        grant({ id: "g1", consentType: "AllPrincipals" }),
        grant({ id: "g2", consentType: "Principal", principalId: "u1" }),
      ],
      resourceById,
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.consentType).sort()).toEqual([
      "AllPrincipals",
      "Principal",
    ]);
  });

  it("treats an unexpected consentType as per-user, the narrower reading", () => {
    const [row] = buildDelegatedGrantRows(
      [grant({ consentType: "SomethingNew" })],
      resourceById,
    );
    expect(row.consentType).toBe("Principal");
  });

  it("labels the resource from the lookup", () => {
    const [row] = buildDelegatedGrantRows([grant({})], resourceById);
    expect(row.resourceDisplayName).toBe("Microsoft Graph");
    expect(row.resourceAppId).toBe(GRAPH_APP_ID);
  });
});
