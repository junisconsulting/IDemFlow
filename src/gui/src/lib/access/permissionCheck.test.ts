import { describe, it, expect } from "vitest";
import { GraphApiError } from "@/lib/errors";
import {
  apiHoldings,
  buildRows,
  dropActivations,
  dropGroupActivations,
  nextPimStatus,
  onBehalfOfLabel,
  ownersKey,
  pathExplanation,
  pathLabel,
  permissionOptions,
  presetPermissionNames,
  presetRoleIds,
  roleHoldings,
  rowKeyPath,
  scopeLabel,
  sitesHint,
  toHolder,
} from "@/lib/access/permissionCheck";
import type {
  DirectoryObjectInfo,
  PathReads,
  RawGroupEligibility,
} from "@/lib/access/permissionCheck";
import type { ApiPermissionOption, PermissionCheckRow, RoleOption } from "@/types/permissionCheck";

const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const SPO_APP_ID = "00000003-0000-0ff1-ce00-000000000000";
const MICROSOFT_TENANT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";

// From the tier data: a T0 and a T2 Graph permission, a T0 and a T1 role.
const T0_PERMISSION = { id: "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8", name: "RoleManagement.ReadWrite.Directory" };
const T2_PERMISSION = { id: "df021288-bdef-4463-88db-98f22de89214", name: "User.Read.All" };
const GA = "62e90394-69f5-4237-9190-012177145e10";
const HELPDESK = "729827e3-9c14-49f7-bb1b-9608f156bbb8";

const user = (id: string, upn = `${id}@contoso.com`): DirectoryObjectInfo => ({
  id,
  "@odata.type": "#microsoft.graph.user",
  displayName: `User ${id}`,
  userPrincipalName: upn,
});
const sp = (id: string, extra: Partial<DirectoryObjectInfo> = {}): DirectoryObjectInfo => ({
  id,
  "@odata.type": "#microsoft.graph.servicePrincipal",
  displayName: `App ${id}`,
  appId: `appid-${id}`,
  servicePrincipalType: "Application",
  accountEnabled: true,
  ...extra,
});
const group = (id: string): DirectoryObjectInfo => ({
  id,
  "@odata.type": "#microsoft.graph.group",
  displayName: `Group ${id}`,
});

function reads(partial: Partial<PathReads> = {}): PathReads {
  return {
    objects: new Map(),
    members: new Map(),
    owners: new Map(),
    groupEligibility: new Map(),
    ...partial,
  };
}

const objectsOf = (...objects: DirectoryObjectInfo[]) => new Map(objects.map((o) => [o.id, o]));

const option = (
  name: string,
  appRoleIds: string[],
  hasDelegated = false,
  tier: ApiPermissionOption["tier"] = null,
): ApiPermissionOption => ({ name, appRoleIds, hasDelegated, tier });

describe("permissionOptions", () => {
  it("merges the application and the delegated permission of one name", () => {
    const options = permissionOptions(
      GRAPH_APP_ID,
      [{ id: T2_PERMISSION.id, value: T2_PERMISSION.name, isEnabled: true, allowedMemberTypes: ["Application"] }],
      [{ id: "s1", value: T2_PERMISSION.name, isEnabled: true }],
    );
    expect(options).toEqual([
      { name: T2_PERMISSION.name, appRoleIds: [T2_PERMISSION.id], hasDelegated: true, tier: "t2" },
    ]);
  });

  it("tiers Microsoft Graph's permissions only: the same id and name on another API is Unclassified", () => {
    const [option] = permissionOptions(
      SPO_APP_ID,
      [{ id: T0_PERMISSION.id, value: T0_PERMISSION.name, isEnabled: true, allowedMemberTypes: ["Application"] }],
      [],
    );
    expect(option.tier).toBeNull();
  });

  it("keeps app roles assigned to users, drops disabled entries, falls back to the display name", () => {
    const options = permissionOptions(
      GRAPH_APP_ID,
      [
        { id: "r1", value: "Admin", isEnabled: true, allowedMemberTypes: ["User"] },
        { id: "r2", value: "Retired", isEnabled: false, allowedMemberTypes: ["User"] },
        { id: "r3", value: null, displayName: "Auditor", isEnabled: true, allowedMemberTypes: ["User"] },
      ],
      [{ id: "s1", value: "Old.Scope", isEnabled: false }],
    );
    expect(options.map((o) => o.name)).toEqual(["Admin", "Auditor"]);
    // An own-app role held by users is not an application permission: no tier.
    expect(options.every((o) => o.tier === null)).toBe(true);
  });

  it("gives a tier only to names that exist as application permissions", () => {
    const [delegatedOnly] = permissionOptions(GRAPH_APP_ID, [], [{ id: "s1", value: T0_PERMISSION.name, isEnabled: true }]);
    expect(delegatedOnly.tier).toBeNull();
  });
});

describe("presets", () => {
  const options = [
    option("Example.Tier0", ["a"], false, "t0"),
    option("Example.Tier1", ["b"], false, "t1"),
    option("Example.Tier2", ["c"], false, "t2"),
    option("Example.DelegatedOnly", [], true),
  ];

  it("T0 ticks the T0 names this API publishes", () => {
    expect(presetPermissionNames(options, "t0")).toEqual(["Example.Tier0"]);
  });

  it("T0+T1 adds the T1 names and never a T2 or unclassified one", () => {
    expect(presetPermissionNames(options, "t0t1")).toEqual(["Example.Tier0", "Example.Tier1"]);
  });

  it("role presets follow the role classification", () => {
    const roles: RoleOption[] = [
      { id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" },
      { id: HELPDESK, displayName: "Helpdesk Administrator", isBuiltIn: true, tier: "t1" },
      { id: "custom", displayName: "Custom", isBuiltIn: false, tier: null },
    ];
    expect(presetRoleIds(roles, "t0")).toEqual([GA]);
    expect(presetRoleIds(roles, "t0t1")).toEqual([GA, HELPDESK]);
  });
});

describe("sitesHint", () => {
  it("names the other SharePoint API when a Sites permission is selected", () => {
    expect(sitesHint(GRAPH_APP_ID, ["Sites.Selected"])).toBe("Office 365 SharePoint Online");
    expect(sitesHint(SPO_APP_ID, ["Sites.FullControl.All"])).toBe("Microsoft Graph");
  });

  it("stays silent without a Sites permission or on another API", () => {
    expect(sitesHint(GRAPH_APP_ID, ["Mail.Read"])).toBeNull();
    expect(sitesHint("other-app", ["Sites.Read.All"])).toBeNull();
  });
});

describe("apiHoldings", () => {
  const selected = [option("Mail.Read", ["role-mail"], true), option("Admin", ["role-admin"])];

  it("matches app role assignments by id and types them by holder", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option(T0_PERMISSION.name, [T0_PERMISSION.id]), ...selected],
      [
        { id: "1", appRoleId: T0_PERMISSION.id, principalId: "sp1", principalType: "ServicePrincipal", principalDisplayName: "Backup" },
        { id: "2", appRoleId: "role-admin", principalId: "u1", principalType: "User" },
        { id: "3", appRoleId: "role-other", principalId: "sp2", principalType: "ServicePrincipal" },
      ],
      [],
    );
    expect(holdings).toHaveLength(2);
    expect(holdings[0]).toMatchObject({ principalId: "sp1", rightType: "application", tier: "t0", fallbackName: "Backup" });
    // Held by a user, an app role is not an application permission and carries no tier.
    expect(holdings[1]).toMatchObject({ principalId: "u1", rightType: "appRole", tier: null });
  });

  it("resolves the tier at run time and ignores a tier stored with the option (a watch's old parameters)", () => {
    const [holding] = apiHoldings(
      GRAPH_APP_ID,
      [option(T0_PERMISSION.name, [T0_PERMISSION.id], false, "t2")],
      [{ id: "1", appRoleId: T0_PERMISSION.id, principalId: "sp1", principalType: "ServicePrincipal" }],
      [],
    );
    expect(holding.tier).toBe("t0");
  });

  it("matches grant scopes by whole tokens and splits admin from user consent", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      selected,
      [],
      [
        { id: "g1", clientId: "c1", consentType: "AllPrincipals", principalId: null, scope: "openid Mail.ReadWrite" },
        { id: "g2", clientId: "c1", consentType: "AllPrincipals", principalId: null, scope: " Mail.Read  Mail.Read " },
        { id: "g3", clientId: "c2", consentType: "Principal", principalId: "u9", scope: "Mail.Read" },
        { id: "g4", clientId: "c3", consentType: "SomethingNew", principalId: "u8", scope: "Mail.Read" },
      ],
    );
    expect(holdings.map((h) => [h.principalId, h.relation, h.consentUserId])).toEqual([
      ["c1", "adminConsent", undefined],
      ["c2", "userConsent", "u9"],
      // An unknown consent type is read as the narrower claim.
      ["c3", "userConsent", "u8"],
    ]);
    expect(holdings.every((h) => h.rightType === "delegated" && h.tier === null)).toBe(true);
  });
});

describe("roleHoldings", () => {
  const roles: RoleOption[] = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" }];

  it("reads active and eligible assignments of the selected roles only", () => {
    const holdings = roleHoldings(
      roles,
      [
        { id: "a1", roleDefinitionId: GA, principalId: "u1" },
        { id: "a2", roleDefinitionId: "other", principalId: "u2" },
      ],
      [{ id: "e1", roleDefinitionId: GA, principalId: "u3", directoryScopeId: "/administrativeUnits/au1", memberType: "Direct" }],
    );
    expect(holdings.map((h) => [h.principalId, h.eligible, h.scopeId, h.tier])).toEqual([
      ["u1", false, "/", "t0"],
      ["u3", true, "/administrativeUnits/au1", "t0"],
    ]);
  });

  it("resolves the tier from the role definition id and ignores a tier an older watch still stores", () => {
    const stale: RoleOption[] = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t2" }];
    const [holding] = roleHoldings(stale, [{ id: "a1", roleDefinitionId: GA, principalId: "u1" }], []);
    expect(holding.tier).toBe("t0");
  });

  it("takes the tier the T0 Rights Watch judged for a custom role, which the tier data does not know (ADR 0025)", () => {
    const custom = [{ id: "custom", displayName: "Consent delegate", isBuiltIn: false, judgedTier: "t0" as const }];
    const [holding] = roleHoldings(custom, [{ id: "a1", roleDefinitionId: "custom", principalId: "u1" }], []);
    expect(holding.tier).toBe("t0");
  });

  it("drops eligibilities Graph inherits through a group — the group expansion lists them", () => {
    const holdings = roleHoldings(roles, [], [
      { id: "e1", roleDefinitionId: GA, principalId: "g1", memberType: "Direct" },
      { id: "e2", roleDefinitionId: GA, principalId: "u1", memberType: "Group" },
    ]);
    expect(holdings.map((h) => h.principalId)).toEqual(["g1"]);
  });
});

describe("buildRows", () => {
  it("adds the owners of a service principal and of its application, with the right's tier", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option(T0_PERMISSION.name, [T0_PERMISSION.id])],
      [{ id: "1", appRoleId: T0_PERMISSION.id, principalId: "sp1", principalType: "ServicePrincipal" }],
      [],
    );
    const { rows, unreadable } = buildRows(
      holdings,
      reads({
        objects: objectsOf(sp("sp1")),
        owners: new Map([
          [ownersKey("servicePrincipal", "sp1"), [user("alice")]],
          [ownersKey("application", "appid-sp1"), [user("bob")]],
        ]),
      }),
    );
    expect(unreadable).toEqual([]);
    expect(rows.map((r) => [r.holder.id, pathLabel(r), r.tier])).toEqual([
      ["sp1", "Direct", "t0"],
      ["alice", "Owner of service principal App sp1", "t0"],
      ["bob", "Owner of application App sp1", "t0"],
    ]);
  });

  it("goes one level deep: the owners of an owner are not listed", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option("Mail.Read", ["role-mail"])],
      [{ id: "1", appRoleId: "role-mail", principalId: "sp1", principalType: "ServicePrincipal" }],
      [],
    );
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(sp("sp1")),
        owners: new Map([
          [ownersKey("servicePrincipal", "sp1"), [sp("sp2")]],
          // sp2's own owner — reachable only through two hops, so not a row.
          [ownersKey("servicePrincipal", "sp2"), [user("deep")]],
          [ownersKey("application", "appid-sp1"), []],
        ]),
      }),
    );
    expect(rows.map((r) => r.holder.id)).toEqual(["sp1", "sp2"]);
  });

  it("reads no owners for a managed identity", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option("Mail.Read", ["role-mail"])],
      [{ id: "1", appRoleId: "role-mail", principalId: "mi1", principalType: "ServicePrincipal" }],
      [],
    );
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(sp("mi1", { servicePrincipalType: "ManagedIdentity" })),
        owners: new Map([[ownersKey("servicePrincipal", "mi1"), [user("alice")]]]),
      }),
    );
    expect(rows.map((r) => [r.holder.kind, r.relation])).toEqual([["managedIdentity", "direct"]]);
  });

  it("gives a group's app role to its user members only, and adds its owners", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option("Admin", ["role-admin"])],
      [{ id: "1", appRoleId: "role-admin", principalId: "g1", principalType: "Group" }],
      [],
    );
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(group("g1")),
        members: new Map([["g1", [user("u1"), sp("sp1"), group("nested")]]]),
        owners: new Map([[ownersKey("group", "g1"), [user("owner")]]]),
      }),
    );
    expect(rows.map((r) => [r.holder.id, pathLabel(r)])).toEqual([
      ["g1", "Direct"],
      ["u1", "Member of group Group g1"],
      ["owner", "Owner of group Group g1"],
    ]);
  });

  it("expands a group eligible for a role: members, PIM for Groups members and owners", () => {
    const roles: RoleOption[] = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" }];
    const holdings = roleHoldings(roles, [], [{ id: "e1", roleDefinitionId: GA, principalId: "g1", memberType: "Direct" }]);
    const eligibility: RawGroupEligibility[] = [
      { id: "p1", accessId: "member", principalId: "u2", principal: user("u2") },
      { id: "p2", accessId: "owner", principalId: "u3" },
    ];
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(group("g1"), user("u3")),
        members: new Map([["g1", [user("u1"), sp("sp1")]]]),
        owners: new Map([[ownersKey("group", "g1"), [user("owner")]]]),
        groupEligibility: new Map([["g1", eligibility]]),
      }),
    );
    expect(rows.map((r) => [r.holder.id, pathLabel(r), r.tier])).toEqual([
      ["g1", "Direct, PIM eligible", "t0"],
      ["u1", "Member of eligible group Group g1", "t0"],
      // A service principal in a role-assignable group holds its role.
      ["sp1", "Member of eligible group Group g1", "t0"],
      ["owner", "Owner of eligible group Group g1", "t0"],
      ["u2", "Eligible member of eligible group Group g1", "t0"],
      ["u3", "Eligible owner of eligible group Group g1", "t0"],
    ]);
  });

  it("adds the owners of a role-holding service principal and of its app registration", () => {
    const roles: RoleOption[] = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" }];
    const holdings = roleHoldings(roles, [{ id: "a1", roleDefinitionId: GA, principalId: "sp1" }], []);
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(sp("sp1")),
        owners: new Map([
          [ownersKey("servicePrincipal", "sp1"), [user("alice")]],
          [ownersKey("application", "appid-sp1"), [user("bob")]],
        ]),
      }),
    );
    expect(rows.map((r) => [r.holder.id, pathLabel(r)])).toEqual([
      ["sp1", "Direct"],
      ["alice", "Owner of service principal App sp1"],
      ["bob", "Owner of application App sp1"],
    ]);
  });

  it("labels an eligible member of a group that holds the role actively", () => {
    const roles: RoleOption[] = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" }];
    const holdings = roleHoldings(roles, [{ id: "a1", roleDefinitionId: GA, principalId: "g1" }], []);
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(group("g1")),
        groupEligibility: new Map([["g1", [{ id: "p1", accessId: "member", principalId: "u2", principal: user("u2") }]]]),
      }),
    );
    expect(rows.map(pathLabel)).toEqual(["Direct", "Eligible member of group Group g1"]);
  });

  it("names every object whose paths could not be read, instead of showing none", () => {
    const roles: RoleOption[] = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" }];
    const holdings = roleHoldings(roles, [
      { id: "a1", roleDefinitionId: GA, principalId: "g1" },
      { id: "a2", roleDefinitionId: GA, principalId: "sp1" },
    ], []);
    const { rows, unreadable } = buildRows(
      holdings,
      reads({
        objects: objectsOf(group("g1"), sp("sp1")),
        members: new Map([["g1", null]]),
        owners: new Map([
          [ownersKey("group", "g1"), null],
          [ownersKey("servicePrincipal", "sp1"), null],
        ]),
        groupEligibility: new Map([["g1", null]]),
      }),
    );
    expect(rows.map((r) => r.holder.id)).toEqual(["g1", "sp1"]);
    expect(unreadable).toEqual([
      { id: "g1", displayName: "Group g1", kind: "group" },
      { id: "sp1", displayName: "App sp1", kind: "servicePrincipal" },
    ]);
  });

  it("keeps a holder whose object cannot be resolved, named as Graph named it", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option("Mail.Read", ["role-mail"])],
      [{ id: "1", appRoleId: "role-mail", principalId: "gone", principalType: "ServicePrincipal", principalDisplayName: "Old app" }],
      [],
    );
    const { rows } = buildRows(holdings, reads());
    // The object is gone, so its kind is honestly unknown — the name Graph kept stays.
    expect(rows[0].holder).toEqual({
      id: "gone",
      displayName: "Old app",
      kind: "unknown",
      isMicrosoft: false,
      isDisabled: false,
    });
  });

  it("lists the client of a delegated grant as holder, and one owner row per right", () => {
    const holdings = apiHoldings(
      GRAPH_APP_ID,
      [option("Mail.Read", [], true)],
      [],
      [
        { id: "g1", clientId: "c1", consentType: "AllPrincipals", principalId: null, scope: "Mail.Read" },
        { id: "g2", clientId: "c1", consentType: "Principal", principalId: "u1", scope: "Mail.Read" },
        { id: "g3", clientId: "c1", consentType: "Principal", principalId: "u2", scope: "Mail.Read" },
      ],
    );
    const { rows } = buildRows(
      holdings,
      reads({
        objects: objectsOf(sp("c1"), user("u1")),
        owners: new Map([
          [ownersKey("servicePrincipal", "c1"), [user("owner")]],
          [ownersKey("application", "appid-c1"), []],
        ]),
      }),
    );
    expect(rows.map((r) => [r.holder.id, pathLabel(r), onBehalfOfLabel(r.onBehalfOf)])).toEqual([
      ["c1", "Admin consent", "All users"],
      ["owner", "Owner of service principal App c1", ""],
      ["c1", "User consent", "User u1"],
      // An unresolved consenting user keeps the row, labelled by id.
      ["c1", "User consent", "u2"],
    ]);
  });

  it("resolves the scope of a role row", () => {
    const roles: RoleOption[] = [{ id: HELPDESK, displayName: "Helpdesk Administrator", isBuiltIn: true, tier: "t1" }];
    const holdings = roleHoldings(roles, [
      { id: "a1", roleDefinitionId: HELPDESK, principalId: "u1", directoryScopeId: "/administrativeUnits/au1" },
      { id: "a2", roleDefinitionId: HELPDESK, principalId: "u1", directoryScopeId: "/app1" },
      { id: "a3", roleDefinitionId: HELPDESK, principalId: "u1", directoryScopeId: "/" },
    ], []);
    const { rows } = buildRows(
      holdings,
      reads({
        // An administrative unit is a directory object: its name comes from getByIds too.
        objects: objectsOf(user("u1"), { id: "app1", displayName: "Payroll" }, { id: "au1", displayName: "Finance" }),
      }),
    );
    expect(rows.map((r) => scopeLabel(r.scope))).toEqual(["Admin unit: Finance", "Payroll", "Tenant"]);
  });
});

describe("pathExplanation", () => {
  const app = { id: "a", displayName: "n8n", kind: "application" as const };
  const grp = { id: "g", displayName: "G", kind: "group" as const };
  const base = { eligible: false, viaEligible: false };

  it("says nothing for a plain direct assignment", () => {
    expect(pathExplanation({ ...base, relation: "direct", rightType: "application" })).toBeNull();
  });

  it("explains that an app owner can sign in as the app — or act for its users", () => {
    expect(pathExplanation({ ...base, relation: "owner", via: app, rightType: "application" })).toBe(
      "Owners can add a secret to this app and sign in as it — using this permission with no user involved.",
    );
    expect(pathExplanation({ ...base, relation: "owner", via: app, rightType: "delegated" })).toBe(
      "Owners can sign users in through this app and act for them without a consent prompt — within each user's own rights.",
    );
  });

  it("explains group owners, including the PIM variants", () => {
    expect(pathExplanation({ ...base, relation: "owner", via: grp, rightType: "role" })).toBe(
      "Owners can add members to this group, who then hold the role.",
    );
    expect(pathExplanation({ relation: "owner", via: grp, rightType: "role", eligible: true, viaEligible: true })).toBe(
      "After activating ownership in PIM, owners can add members to this group, who can then activate the role in PIM.",
    );
  });

  it("explains membership and consent", () => {
    expect(pathExplanation({ ...base, relation: "member", via: grp, rightType: "appRole" })).toBe(
      "Holds the app role as a member of this group.",
    );
    expect(pathExplanation({ ...base, relation: "member", via: grp, rightType: "role", viaEligible: true })).toBe(
      "Member of a group that is eligible for the role: can activate it through the group in PIM.",
    );
    expect(pathExplanation({ ...base, relation: "adminConsent", rightType: "delegated" })).toMatch(/any user in the tenant/);
  });
});

describe("nextPimStatus", () => {
  const licence = new GraphApiError(400, { error: { code: "AadPremiumLicenseRequired", message: "No P2" } });
  const denied = new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "Denied" } });

  it("lets a missing licence win over any other failure, in either order", () => {
    expect(nextPimStatus(nextPimStatus("ok", denied), licence)).toBe("unlicensed");
    expect(nextPimStatus(nextPimStatus("ok", licence), denied)).toBe("unlicensed");
  });

  it("reads any other failure as a gap", () => {
    expect(nextPimStatus("ok", denied)).toBe("unreadable");
    expect(nextPimStatus("ok", new Error("network down"))).toBe("unreadable");
  });
});

describe("toHolder", () => {
  it("flags Microsoft and disabled service principals", () => {
    expect(toHolder(sp("x", { appOwnerOrganizationId: MICROSOFT_TENANT, accountEnabled: false }))).toMatchObject({
      kind: "servicePrincipal",
      subtitle: "appid-x",
      isMicrosoft: true,
      isDisabled: true,
    });
    // A disabled USER is not what the flag means.
    expect(toHolder({ ...user("u"), accountEnabled: false }).isDisabled).toBe(false);
  });
});

describe("pathLabel", () => {
  it("spells out owners of each object kind", () => {
    const via = (kind: "group" | "application" | "servicePrincipal") => ({ id: "x", displayName: "X", kind });
    expect(pathLabel({ relation: "owner", via: via("application"), eligible: false, viaEligible: false })).toBe("Owner of application X");
    expect(pathLabel({ relation: "owner", via: via("servicePrincipal"), eligible: false, viaEligible: false })).toBe("Owner of service principal X");
    expect(pathLabel({ relation: "owner", via: via("group"), eligible: true, viaEligible: false })).toBe("Eligible owner of group X");
  });
});

describe("dropActivations", () => {
  const assignment = (id: string, principalId = "u1") => ({ id, roleDefinitionId: "r", principalId, directoryScopeId: "/" });

  it("drops the assignments that are PIM activations, by assignment id", () => {
    const active = [assignment("a1"), assignment("a2")];
    const kept = dropActivations(active, [
      { roleAssignmentOriginId: "a1", assignmentType: "Activated" },
      { roleAssignmentOriginId: "a2", assignmentType: "Assigned" },
    ]);
    expect(kept.map((a) => a.id)).toEqual(["a2"]);
  });

  it("keeps a permanent assignment of someone whose other assignment is an activation (PIM bypass)", () => {
    // Same principal and role: only the id tells the two apart.
    const kept = dropActivations([assignment("activated", "u1"), assignment("permanent", "u1")], [
      { roleAssignmentOriginId: "activated", assignmentType: "Activated" },
    ]);
    expect(kept.map((a) => a.id)).toEqual(["permanent"]);
  });
});

describe("dropGroupActivations", () => {
  const group = { id: "g1", displayName: "Admins", kind: "group" as const };
  const member = (holder: string, extra: Partial<PermissionCheckRow> = {}): PermissionCheckRow => ({
    key: `${holder}-${extra.relation ?? "member"}-${extra.eligible ? "e" : ""}`,
    holder: { id: holder, displayName: holder, kind: "user", isMicrosoft: false, isDisabled: false },
    right: "Global Administrator",
    rightType: "role",
    relation: "member",
    via: group,
    eligible: false,
    viaEligible: false,
    tier: "t0",
    ...extra,
  });

  it("drops the active membership a PIM for Groups activation created, and keeps its eligibility", () => {
    const rows = [member("u1"), member("u1", { eligible: true })];
    const kept = dropGroupActivations(rows, new Map([["g1", [{ principalId: "u1", accessId: "member", assignmentType: "Activated" }]]]));
    expect(kept.map((r) => r.eligible)).toEqual([true]);
  });

  it("keeps a permanent membership next to an eligibility (a PIM bypass), and an activated ownership apart from membership", () => {
    const rows = [member("u2"), member("u3")];
    const kept = dropGroupActivations(
      rows,
      new Map([["g1", [
        { principalId: "u2", accessId: "member", assignmentType: "assigned" },
        { principalId: "u3", accessId: "owner", assignmentType: "activated" },
      ]]]),
    );
    expect(kept).toHaveLength(2);
  });
});

describe("rowKeyPath", () => {
  it("reads the path object and eligibility back from a real row key", () => {
    const holdings = roleHoldings(
      [{ id: GA, displayName: "Global Administrator", isBuiltIn: true }],
      [{ id: "ra", roleDefinitionId: GA, principalId: "g1", directoryScopeId: "/" }],
      [],
    );
    const { rows } = buildRows(holdings, {
      objects: new Map([["g1", { id: "g1", "@odata.type": "#microsoft.graph.group", displayName: "Admins" }], ["u1", user("u1")]]),
      members: new Map([["g1", [user("u1")]]]),
      owners: new Map(),
      groupEligibility: new Map([["g1", [{ id: "x", accessId: "member", principalId: "u1", principal: user("u1") }]]]),
    });
    const viaMember = rows.find((r) => r.relation === "member" && !r.eligible)!;
    const eligibleMember = rows.find((r) => r.relation === "member" && r.eligible)!;
    const direct = rows.find((r) => r.relation === "direct")!;
    expect(rowKeyPath(viaMember.key)).toEqual({ viaId: "g1", eligible: false, parsed: true });
    expect(rowKeyPath(eligibleMember.key)).toMatchObject({ viaId: "g1", eligible: true });
    expect(rowKeyPath(direct.key)).toMatchObject({ viaId: null, eligible: false });
  });

  it("reads a key of another shape as possibly hidden, never as removable", () => {
    expect(rowKeyPath("not-a-key")).toEqual({ viaId: null, eligible: true, parsed: false });
  });
});
