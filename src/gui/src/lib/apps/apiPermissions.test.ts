import { describe, it, expect } from "vitest";
import {
  addScopes,
  buildConsentPlan,
  planGrants,
  buildRequiredResourceAccess,
  describeOperation,
  mapConsentError,
  leanerPermissionHint,
  mergeApiPermissions,
  permissionKey,
  removeScopes,
  splitScopes,
} from "./apiPermissions";
import { GraphApiError } from "@/lib/errors";
import { APPLICATION_PERMISSIONS, MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import { NO_ROLE_LABEL } from "@/lib/access/appPermissions";
import type {
  GraphRequiredResourceAccess,
  ManagedApiPermission,
  PermissionRef,
  ResourceApiCatalog,
} from "@/types/apiPermission";

const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const GRAPH_SP_ID = "sp-graph";
const DEFENDER_APP_ID = "fc780465-2017-40d4-a0c5-307022471b92";
const DEFENDER_SP_ID = "sp-defender";

const MAIL_SEND = "role-mail-send";
/** RoleManagement.ReadWrite.Directory's appRole id: Tier 0 in the tier data. */
const ROLE_MGMT = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
const USER_READ = "scope-user-read";
const MAIL_READ = "scope-mail-read";

const graphCatalog: ResourceApiCatalog = {
  id: GRAPH_SP_ID,
  appId: GRAPH_APP_ID,
  displayName: "Microsoft Graph",
  appRoles: [
    { id: MAIL_SEND, name: "Mail.Send", displayName: "Send mail", description: "Send mail as any user" },
    {
      id: ROLE_MGMT,
      name: "RoleManagement.ReadWrite.Directory",
      displayName: "Manage roles",
      description: "Read and write all role assignments",
    },
  ],
  delegatedScopes: [
    { id: USER_READ, name: "User.Read", displayName: "Sign in", description: "Sign in and read profile" },
    { id: MAIL_READ, name: "Mail.Read", displayName: "Read mail", description: "Read user mail" },
  ],
};

const defenderCatalog: ResourceApiCatalog = {
  id: DEFENDER_SP_ID,
  appId: DEFENDER_APP_ID,
  displayName: "WindowsDefenderATP",
  appRoles: [
    { id: "role-machine-read", name: "Machine.Read.All", displayName: "Read machines", description: null },
  ],
  delegatedScopes: [],
};

const catalogs = [graphCatalog, defenderCatalog];

/** Minimal row factory — only the fields a given assertion cares about. */
function row(over: Partial<ManagedApiPermission>): ManagedApiPermission {
  return {
    key: "k",
    resourceAppId: GRAPH_APP_ID,
    resourceId: GRAPH_SP_ID,
    resourceDisplayName: "Microsoft Graph",
    permissionId: MAIL_SEND,
    name: "Mail.Send",
    type: "Application",
    description: null,
    status: "configured",
    tier: null,
    principalConsentCount: 0,
    ...over,
  };
}

// ── Merge ───────────────────────────────────────────────────────────────

describe("mergeApiPermissions", () => {
  it("marks a declared but never consented permission as configured", () => {
    const rows = mergeApiPermissions({
      declared: [{ resourceAppId: GRAPH_APP_ID, resourceAccess: [{ id: MAIL_SEND, type: "Role" }] }],
      appRoleAssignments: [],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Mail.Send",
      type: "Application",
      status: "configured",
      resourceDisplayName: "Microsoft Graph",
    });
  });

  it("marks a declared AND consented permission as granted, carrying the revoke handle", () => {
    const rows = mergeApiPermissions({
      declared: [{ resourceAppId: GRAPH_APP_ID, resourceAccess: [{ id: MAIL_SEND, type: "Role" }] }],
      appRoleAssignments: [{ id: "assignment-1", appRoleId: MAIL_SEND, resourceId: GRAPH_SP_ID }],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("granted");
    expect(rows[0].assignmentId).toBe("assignment-1");
  });

  it("surfaces a grant nobody declared as granted-undeclared", () => {
    // Granted but not declared: effective access that the app
    // registration's own permission list never shows.
    const rows = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [{ id: "assignment-1", appRoleId: MAIL_SEND, resourceId: GRAPH_SP_ID }],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("granted-undeclared");
  });

  it("does not flag a bare service principal's grants as undeclared", () => {
    // A managed identity has no app registration, so "granted but not declared"
    // is not drift — it is the only state it can ever be in. Flagging it would
    // put an amber warning on every row of every managed identity.
    const rows = mergeApiPermissions({
      declared: null,
      appRoleAssignments: [{ id: "a1", appRoleId: MAIL_SEND, resourceId: GRAPH_SP_ID }],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows[0].status).toBe("granted");
  });

  it("still flags undeclared grants when a declaration WAS read", () => {
    const rows = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [{ id: "a1", appRoleId: MAIL_SEND, resourceId: GRAPH_SP_ID }],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows[0].status).toBe("granted-undeclared");
  });

  it("keeps a row for an unresolvable permission GUID instead of dropping it", () => {
    // A dropped row would read as "this permission was never granted".
    const rows = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [{ id: "a1", appRoleId: "unknown-guid", resourceId: GRAPH_SP_ID }],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("unknown-guid");
    expect(rows[0].tier).toBeNull();
  });

  it("labels the all-zero app role and gives it no tier", () => {
    const rows = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [
        { id: "a1", appRoleId: "00000000-0000-0000-0000-000000000000", resourceId: GRAPH_SP_ID },
      ],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows[0].name).toBe(NO_ROLE_LABEL);
    expect(rows[0].tier).toBeNull();
  });

  it("splits a delegated grant's scope string into one row per permission", () => {
    const rows = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [],
      delegatedGrants: [
        {
          id: "grant-1",
          clientId: "client",
          resourceId: GRAPH_SP_ID,
          consentType: "AllPrincipals",
          scope: "User.Read Mail.Read",
        },
      ],
      catalogs,
    });

    expect(rows.map((r) => r.name).sort()).toEqual(["Mail.Read", "User.Read"]);
    expect(rows.every((r) => r.type === "Delegated")).toBe(true);
    expect(rows.every((r) => r.grantId === "grant-1")).toBe(true);
  });

  it("collapses per-user consents into a count rather than one row each", () => {
    const rows = mergeApiPermissions({
      declared: [{ resourceAppId: GRAPH_APP_ID, resourceAccess: [{ id: USER_READ, type: "Scope" }] }],
      appRoleAssignments: [],
      delegatedGrants: [
        { id: "g1", clientId: "c", resourceId: GRAPH_SP_ID, consentType: "Principal", scope: "User.Read" },
        { id: "g2", clientId: "c", resourceId: GRAPH_SP_ID, consentType: "Principal", scope: "User.Read" },
        { id: "g3", clientId: "c", resourceId: GRAPH_SP_ID, consentType: "Principal", scope: "User.Read" },
      ],
      catalogs,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].principalConsentCount).toBe(3);
    // No tenant-wide grant exists, so there is nothing for a revoke to target.
    expect(rows[0].grantId).toBeUndefined();
    expect(rows[0].status).toBe("configured");
  });

  it("gives a permission consented ONLY per-user its own row", () => {
    // That access is real and invisible everywhere else in IDemFlow.
    const rows = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [],
      delegatedGrants: [
        { id: "g1", clientId: "c", resourceId: GRAPH_SP_ID, consentType: "Principal", scope: "Mail.Read" },
      ],
      catalogs,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Mail.Read",
      status: "granted-undeclared",
      principalConsentCount: 1,
    });
    expect(rows[0].grantId).toBeUndefined();
  });

  it("tiers a permission as an application permission but never as a delegated one", () => {
    // The same name carries different risk in each form: a delegated
    // permission never exceeds the signed-in user's own rights.
    const asApplication = mergeApiPermissions({
      declared: [{ resourceAppId: GRAPH_APP_ID, resourceAccess: [{ id: ROLE_MGMT, type: "Role" }] }],
      appRoleAssignments: [],
      delegatedGrants: [],
      catalogs,
    });
    expect(asApplication[0].tier).toBe("t0");

    const asDelegated = mergeApiPermissions({
      declared: [],
      appRoleAssignments: [],
      delegatedGrants: [
        {
          id: "g1",
          clientId: "c",
          resourceId: GRAPH_SP_ID,
          consentType: "AllPrincipals",
          scope: "RoleManagement.ReadWrite.Directory",
        },
      ],
      catalogs,
    });
    expect(asDelegated[0].tier).toBeNull();
  });

  it("tiers only Microsoft Graph's permissions: the same appRole id on another API is Unclassified", () => {
    const rows = mergeApiPermissions({
      declared: [{ resourceAppId: DEFENDER_APP_ID, resourceAccess: [{ id: ROLE_MGMT, type: "Role" }] }],
      appRoleAssignments: [],
      delegatedGrants: [],
      catalogs,
    });
    expect(rows[0].tier).toBeNull();
  });

  it("leaves the tier unknown for a granted application permission whose API could not be read", () => {
    // Which API it belongs to is unknown, so "Unclassified" would be a claim nobody checked.
    const rows = mergeApiPermissions({
      declared: null,
      appRoleAssignments: [{ id: "a1", appRoleId: ROLE_MGMT, resourceId: "sp-unreadable" }],
      delegatedGrants: [],
      catalogs,
    });
    expect(rows[0].tier).toBeUndefined();
  });

  it("falls back to raw ids when the resource API is not in the tenant", () => {
    const rows = mergeApiPermissions({
      declared: [{ resourceAppId: "absent-api", resourceAccess: [{ id: "some-perm", type: "Role" }] }],
      appRoleAssignments: [],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows[0].resourceDisplayName).toBe("absent-api");
    expect(rows[0].resourceId).toBeNull();
  });

  it("groups by resource and puts application permissions before delegated ones", () => {
    const rows = mergeApiPermissions({
      declared: [
        {
          resourceAppId: GRAPH_APP_ID,
          resourceAccess: [
            { id: USER_READ, type: "Scope" },
            { id: MAIL_SEND, type: "Role" },
          ],
        },
        { resourceAppId: DEFENDER_APP_ID, resourceAccess: [{ id: "role-machine-read", type: "Role" }] },
      ],
      appRoleAssignments: [],
      delegatedGrants: [],
      catalogs,
    });

    expect(rows.map((r) => `${r.resourceDisplayName}/${r.name}`)).toEqual([
      "Microsoft Graph/Mail.Send",
      "Microsoft Graph/User.Read",
      "WindowsDefenderATP/Machine.Read.All",
    ]);
  });
});

// ── requiredResourceAccess builders ─────────────────────────────────────

describe("buildRequiredResourceAccess", () => {
  const existing: GraphRequiredResourceAccess[] = [
    {
      resourceAppId: GRAPH_APP_ID,
      resourceAccess: [
        { id: USER_READ, type: "Scope" },
        { id: MAIL_SEND, type: "Role" },
      ],
    },
    { resourceAppId: DEFENDER_APP_ID, resourceAccess: [{ id: "role-machine-read", type: "Role" }] },
  ];

  const ref = {
    resourceAppId: GRAPH_APP_ID,
    resourceId: GRAPH_SP_ID,
    resourceDisplayName: "Microsoft Graph",
    permissionId: ROLE_MGMT,
    name: "RoleManagement.ReadWrite.Directory",
    type: "Application" as const,
  };

  it("preserves every unrelated resource and permission when adding", () => {
    // The whole collection is PATCHed, so anything missing here is DELETED
    // from the tenant. This is the assertion that guards against that.
    const next = buildRequiredResourceAccess(existing, [ref], []);

    expect(next).toHaveLength(2);
    const graph = next.find((e) => e.resourceAppId === GRAPH_APP_ID)!;
    expect(graph.resourceAccess).toHaveLength(3);
    expect(graph.resourceAccess).toContainEqual({ id: USER_READ, type: "Scope" });
    expect(graph.resourceAccess).toContainEqual({ id: MAIL_SEND, type: "Role" });
    expect(graph.resourceAccess).toContainEqual({ id: ROLE_MGMT, type: "Role" });
    expect(next.find((e) => e.resourceAppId === DEFENDER_APP_ID)!.resourceAccess).toHaveLength(1);
  });

  it("creates a resource block for an API that had none", () => {
    const next = buildRequiredResourceAccess(
      [],
      [{ ...ref, resourceAppId: DEFENDER_APP_ID, permissionId: "role-machine-read" }],
      [],
    );

    expect(next).toEqual([
      { resourceAppId: DEFENDER_APP_ID, resourceAccess: [{ id: "role-machine-read", type: "Role" }] },
    ]);
  });

  it("is idempotent — adding the same permission twice yields one entry", () => {
    const once = buildRequiredResourceAccess(existing, [ref], []);
    const twice = buildRequiredResourceAccess(once, [ref], []);

    expect(twice).toEqual(once);
  });

  it("removes one permission and leaves the others", () => {
    const next = buildRequiredResourceAccess(
      existing,
      [],
      [{ ...ref, permissionId: MAIL_SEND, name: "Mail.Send" }],
    );

    const graph = next.find((e) => e.resourceAppId === GRAPH_APP_ID)!;
    expect(graph.resourceAccess).toEqual([{ id: USER_READ, type: "Scope" }]);
  });

  it("drops the whole resource block when its last permission is removed", () => {
    const next = buildRequiredResourceAccess(
      existing,
      [],
      [
        { ...ref, resourceAppId: DEFENDER_APP_ID, permissionId: "role-machine-read", name: "Machine.Read.All" },
      ],
    );

    expect(next.map((e) => e.resourceAppId)).toEqual([GRAPH_APP_ID]);
  });

  it("distinguishes a Role from a Scope with the same id", () => {
    const collision: GraphRequiredResourceAccess[] = [
      {
        resourceAppId: GRAPH_APP_ID,
        resourceAccess: [
          { id: "shared-id", type: "Role" },
          { id: "shared-id", type: "Scope" },
        ],
      },
    ];
    const next = buildRequiredResourceAccess(
      collision,
      [],
      [{ ...ref, permissionId: "shared-id", type: "Application" }],
    );

    expect(next[0].resourceAccess).toEqual([{ id: "shared-id", type: "Scope" }]);
  });

  it("does not mutate the collection it was given", () => {
    const snapshot = JSON.stringify(existing);
    buildRequiredResourceAccess(existing, [ref], [{ ...ref, permissionId: MAIL_SEND }]);

    expect(JSON.stringify(existing)).toBe(snapshot);
  });
});

// ── Scope-string helpers ────────────────────────────────────────────────

describe("scope string handling", () => {
  it("splits on any whitespace run and ignores empties", () => {
    expect(splitScopes("  User.Read   Mail.Read \n Files.Read  ")).toEqual([
      "User.Read",
      "Mail.Read",
      "Files.Read",
    ]);
    expect(splitScopes("")).toEqual([]);
    expect(splitScopes(null)).toEqual([]);
  });

  it("adds without duplicating and preserves existing order", () => {
    expect(addScopes("User.Read", ["Mail.Read"])).toBe("User.Read Mail.Read");
    expect(addScopes("User.Read Mail.Read", ["User.Read"])).toBe("User.Read Mail.Read");
    expect(addScopes("", ["User.Read"])).toBe("User.Read");
  });

  it("removes WHOLE tokens only", () => {
    // The classic bug: a substring replace turns "Mail.ReadWrite" into
    // "Write" and leaves a corrupted grant that still looks plausible.
    expect(removeScopes("Mail.ReadWrite Mail.Read", ["Mail.Read"])).toBe("Mail.ReadWrite");
    expect(removeScopes("Mail.Read Mail.ReadWrite", ["Mail.Read"])).toBe("Mail.ReadWrite");
  });

  it("normalises sloppy whitespace on the way out", () => {
    expect(addScopes("  User.Read    Mail.Read  ", ["Files.Read"])).toBe(
      "User.Read Mail.Read Files.Read",
    );
  });

  it("returns an empty string when the last scope is removed", () => {
    // The signal to DELETE the grant object rather than PATCH it to nothing.
    expect(removeScopes("User.Read", ["User.Read"])).toBe("");
  });

  it("ignores a scope that is not present", () => {
    expect(removeScopes("User.Read", ["Mail.Read"])).toBe("User.Read");
  });
});

// ── Planning ────────────────────────────────────────────────────────────

describe("buildConsentPlan", () => {
  const options = { appId: "app-1", hasServicePrincipal: true };

  it("emits one operation per application permission", () => {
    const plan = buildConsentPlan(
      [
        row({ key: "a", name: "Mail.Send", permissionId: MAIL_SEND }),
        row({ key: "b", name: "RoleManagement.ReadWrite.Directory", permissionId: ROLE_MGMT }),
      ],
      options,
    );

    expect(plan).toHaveLength(2);
    expect(plan.every((op) => op.kind === "grant-app-role")).toBe(true);
  });

  it("collapses delegated permissions of one resource into a single grant", () => {
    // Entra stores ONE grant object per (client, resource, consentType) whose
    // scope is one string — a call per permission would race over it.
    const plan = buildConsentPlan(
      [
        row({ key: "a", type: "Delegated", name: "User.Read", permissionId: USER_READ }),
        row({ key: "b", type: "Delegated", name: "Mail.Read", permissionId: MAIL_READ }),
      ],
      options,
    );

    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ kind: "grant-delegated", resourceId: GRAPH_SP_ID });
    expect(plan[0].kind === "grant-delegated" && plan[0].permissions).toHaveLength(2);
  });

  it("keeps delegated grants of different resources separate", () => {
    const plan = buildConsentPlan(
      [
        row({ key: "a", type: "Delegated", name: "User.Read" }),
        row({
          key: "b",
          type: "Delegated",
          name: "Other.Read",
          resourceId: DEFENDER_SP_ID,
          resourceAppId: DEFENDER_APP_ID,
          resourceDisplayName: "WindowsDefenderATP",
        }),
      ],
      options,
    );

    expect(plan).toHaveLength(2);
  });

  it("creates the service principal first when the app has none", () => {
    const plan = buildConsentPlan([row({ key: "a" })], { ...options, hasServicePrincipal: false });

    expect(plan[0]).toEqual({ kind: "create-service-principal", appId: "app-1" });
    expect(plan[1].kind).toBe("grant-app-role");
  });

  it("skips permissions that are already granted", () => {
    const plan = buildConsentPlan([row({ key: "a", status: "granted" })], options);

    expect(plan).toEqual([]);
  });

  it("cannot grant a delegated permission against an API absent from the tenant", () => {
    const plan = buildConsentPlan(
      [row({ key: "a", type: "Delegated", resourceId: null })],
      options,
    );

    expect(plan).toEqual([]);
  });
});

describe("planGrants", () => {
  const appRole: PermissionRef = {
    resourceAppId: GRAPH_APP_ID,
    resourceId: GRAPH_SP_ID,
    resourceDisplayName: "Microsoft Graph",
    permissionId: MAIL_SEND,
    name: "Mail.Send",
    type: "Application",
  };
  const delegated: PermissionRef = { ...appRole, permissionId: USER_READ, name: "User.Read", type: "Delegated" };

  it("grants a delegated permission on a service principal that has no app registration", () => {
    // A gallery / multi-tenant app (Trello and friends) keeps its application
    // object in the publisher's tenant, so there is nothing here to declare —
    // but admin consent for delegated permissions is the ordinary case for it.
    const plan = planGrants([delegated]);

    expect(plan).toEqual([
      {
        kind: "grant-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        permissions: [delegated],
      },
    ]);
  });

  it("mixes both kinds, collapsing only the delegated ones per resource", () => {
    const plan = planGrants([appRole, delegated, { ...delegated, name: "Mail.Read", permissionId: MAIL_READ }]);

    expect(plan).toHaveLength(2);
    expect(plan[0].kind).toBe("grant-app-role");
    expect(plan[1].kind === "grant-delegated" && plan[1].permissions).toHaveLength(2);
  });

  it("skips a delegated permission whose API is absent from the tenant", () => {
    expect(planGrants([{ ...delegated, resourceId: null }])).toEqual([]);
  });
});

describe("describeOperation", () => {
  it("says plainly that creating the enterprise application is a prerequisite", () => {
    expect(describeOperation({ kind: "create-service-principal", appId: "x" })).toContain(
      "enterprise application",
    );
  });

  it("names the permission and the API it applies to", () => {
    const text = describeOperation({
      kind: "grant-app-role",
      permission: {
        resourceAppId: GRAPH_APP_ID,
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        permissionId: MAIL_SEND,
        name: "Mail.Send",
        type: "Application",
      },
    });

    expect(text).toContain("Mail.Send");
    expect(text).toContain("Microsoft Graph");
  });
});

// ── Error mapping ───────────────────────────────────────────────────────

describe("mapConsentError", () => {
  it("blames the directory role, not the consent, on a 403", () => {
    // The shared map answers this code with "check that the required API
    // permissions are granted with admin consent" — circular advice when
    // granting consent is the action that just failed.
    const message = mapConsentError(
      new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "" } }),
    );

    expect(message).toContain("directory role");
    expect(message).toContain("Application Administrator");
  });

  it("explains a 404 as possible replication lag after creating the enterprise app", () => {
    const message = mapConsentError(
      new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "" } }),
    );

    expect(message).toContain("replicating");
  });

  it("defers to the shared mapper for anything it cannot explain better", () => {
    expect(
      mapConsentError(new GraphApiError(500, { error: { code: "ServiceNotAvailable", message: "" } })),
    ).toBeNull();
    expect(mapConsentError(new Error("boom"))).toBeNull();
  });
});

describe("permissionKey", () => {
  it("separates the two permission types of the same id", () => {
    expect(permissionKey(GRAPH_APP_ID, "Application", "x")).not.toBe(
      permissionKey(GRAPH_APP_ID, "Delegated", "x"),
    );
  });
});

describe("leanerPermissionHint", () => {
  const graphNames = new Set(
    APPLICATION_PERMISSIONS.filter((e) => e.resourceAppId === MICROSOFT_GRAPH_APP_ID).map((e) => e.name),
  );

  it.each([
    ["Group.Read.All", "Group.ReadBasic.All"],
    ["GroupMember.Read.All", "GroupMember.ReadBasic.All"],
    ["User.Read.All", "User.ReadBasic.All"],
  ])("points %s at %s, both real Graph application permissions", (broad, lean) => {
    expect(graphNames.has(broad)).toBe(true);
    expect(graphNames.has(lean)).toBe(true);
    expect(leanerPermissionHint(MICROSOFT_GRAPH_APP_ID, broad, "Application")).toContain(lean);
  });

  it("gives no hint for delegated permissions, other APIs or other permissions", () => {
    expect(leanerPermissionHint(MICROSOFT_GRAPH_APP_ID, "Group.Read.All", "Delegated")).toBeNull();
    expect(leanerPermissionHint("00000002-0000-0ff1-ce00-000000000000", "Group.Read.All", "Application")).toBeNull();
    expect(leanerPermissionHint(MICROSOFT_GRAPH_APP_ID, "Group.ReadBasic.All", "Application")).toBeNull();
  });
});
