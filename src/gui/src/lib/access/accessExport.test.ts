import { describe, it, expect } from "vitest";
import {
  planeText,
  roleText,
  viaText,
  scopeText,
  stateText,
  assignmentTierText,
  highestTierText,
  flattenAssignments,
  ACCESS_CSV_COLUMNS,
  roleAssignmentTable,
  groupMembershipTable,
  ownedObjectTable,
  appPermissionTable,
  resourceLink,
  ownedObjectLink,
} from "@/lib/access/accessExport";
import { buildKeyVaultRows } from "@/lib/access/keyVaultAccess";
import { toCsvString } from "@/lib/csv-export";
import { getEntraAppRegistrationUrl, getEntraGroupUrl } from "@/lib/urls";
import type {
  AccessAssignment,
  AccessPlane,
  AccessResult,
  AppPermissionGrant,
  OwnedObject,
} from "@/types/access";

/** Azure role ids from the tier data: Contributor (Level 1) and Reader (Level 2). */
const AZURE_L1_ROLE = "b24988ac-6180-42a0-ab88-20f7382dd24c";
const AZURE_L2_ROLE = "acdd72a7-3385-48ef-bd42-f606fba81ae7";

/** A minimal assignment; override only the fields a test cares about. */
function row(p: Partial<AccessAssignment> & { plane: AccessPlane }): AccessAssignment {
  return {
    key: `${p.plane}:${p.roleName ?? "r"}`,
    roleId: "role-id",
    roleName: "Some Role",
    scopeLevel: "tenant",
    scopeId: "/",
    via: { kind: "direct" },
    state: "active-permanent",
    tier: null,
    ...p,
  };
}

/** An empty result, then override the planes a test needs. */
function result(over: Partial<AccessResult>): AccessResult {
  return {
    principal: {
      id: "u1",
      displayName: "Test User",
      userPrincipalName: "test@contoso.de",
      kind: "user",
    },
    entra: [],
    azure: [],
    exchange: [],
    exchangeInherited: null,
    sharepoint: [],
    fabric: [],
    defender: [],
    billing: [],
    appPermissions: [],
    credentials: [],
    applicationUnreadable: false,
  pimStatus: "ok",
    signInActivity: null,
    activityDiagnostics: [],
    delegatedGrants: [],
    ownership: [],
    groupMemberships: [],
    ...over,
  };
}

describe("accessExport formatters", () => {
  it("labels the service by plane", () => {
    expect(planeText(row({ plane: "exchange" }))).toBe("Exchange Online");
    expect(planeText(row({ plane: "billing" }))).toBe("Azure Billing");
  });

  it("falls back to the role id when the name is empty", () => {
    expect(roleText(row({ plane: "entra", roleName: "", roleId: "abc" }))).toBe("abc");
    expect(roleText(row({ plane: "entra", roleName: "Reader" }))).toBe("Reader");
  });

  it("renders via as Direct or via {group}", () => {
    expect(viaText(row({ plane: "entra", via: { kind: "direct" } }))).toBe("Direct");
    expect(
      viaText(
        row({
          plane: "entra",
          via: { kind: "group", groupId: "g1", groupName: "Admins" },
        }),
      ),
    ).toBe("via Admins");
  });

  it("renders scope as Tenant, or level + name with id fallback", () => {
    expect(scopeText(row({ plane: "entra", scopeLevel: "tenant" }))).toBe("Tenant");
    expect(
      scopeText(
        row({ plane: "azure", scopeLevel: "subscription", scopeName: "Prod" }),
      ),
    ).toBe("Subscription: Prod");
    expect(
      scopeText(
        row({
          plane: "azure",
          scopeLevel: "resourceGroup",
          scopeName: undefined,
          scopeId: "/subscriptions/x/rg",
        }),
      ),
    ).toBe("Resource Group: /subscriptions/x/rg");
  });

  it("renders state labels", () => {
    expect(stateText(row({ plane: "entra", state: "eligible" }))).toBe("PIM (eligible)");
    expect(stateText(row({ plane: "entra", state: "active-permanent" }))).toBe("Permanent");
    expect(stateText(row({ plane: "azure", state: "active-permanent" }))).toBe("Active");
  });
});

describe("assignmentTierText", () => {
  it("writes an Entra role's tier on the T0–T2 scale, or Unclassified", () => {
    expect(assignmentTierText(row({ plane: "entra", tier: "t0" }))).toBe("T0");
    expect(assignmentTierText(row({ plane: "entra", tier: null }))).toBe("Unclassified");
  });

  it("reads an Azure role's tier from its role definition id, on its own three levels", () => {
    // The row's T0–T2 field is ignored: Azure levels are never mapped onto it.
    expect(assignmentTierText(row({ plane: "azure", roleId: AZURE_L1_ROLE, tier: "t2" }))).toBe(
      "Azure Level 1 · operates the workload",
    );
    expect(assignmentTierText(row({ plane: "azure", roleId: AZURE_L2_ROLE }))).toBe(
      "Azure Level 2 · reads metadata",
    );
    // A custom role, or a row whose role id could not be read.
    expect(assignmentTierText(row({ plane: "azure", roleId: "dddddddd-0000-0000-0000-000000000001" }))).toBe(
      "Unclassified",
    );
    expect(assignmentTierText(row({ plane: "azure", roleId: "" }))).toBe("Unclassified");
  });

  it("gives a Key Vault access policy no tier at all — it is not a role", () => {
    const [policy] = buildKeyVaultRows(
      [{ id: "/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv", policyObjectId: "u1", permSecrets: ["get"] }],
      "u1",
      new Map(),
    );
    expect(assignmentTierText(policy)).toBe("—");
  });
});

describe("highestTierText", () => {
  const app = (privilegeTier: OwnedObject["privilegeTier"]): OwnedObject => ({
    key: "o",
    kind: "servicePrincipal",
    objectId: "o",
    displayName: "App",
    privilegeTier,
  });
  const perm = (tier: AppPermissionGrant["tier"]): AppPermissionGrant => ({
    key: "p",
    permissionType: "application",
    permission: "X",
    resourceId: "r",
    resourceDisplayName: "API",
    tier,
  });

  it("takes the highest T0–T2 tier and never counts an Azure role", () => {
    expect(
      highestTierText(
        result({
          entra: [row({ plane: "entra", tier: "t2" })],
          azure: [row({ plane: "azure", roleId: AZURE_L1_ROLE })],
          ownership: [app("t1")],
        }),
      ),
    ).toBe("T1");
  });

  it("is a dash when nothing is tiered, ignoring groups and devices", () => {
    expect(highestTierText(result({}))).toBe("—");
    expect(
      highestTierText(
        result({
          entra: [row({ plane: "entra", tier: null })],
          ownership: [{ key: "g", kind: "group", objectId: "g", displayName: "G" }],
        }),
      ),
    ).toBe("—");
  });

  it("is Unknown while a tier is unknown, unless a T0 is already known", () => {
    expect(
      highestTierText(result({ appPermissions: [perm(undefined), perm("t1")] })),
    ).toBe("Unknown");
    expect(highestTierText(result({ ownership: [app(undefined)] }))).toBe("Unknown");
    expect(
      highestTierText(result({ appPermissions: [perm(undefined), perm("t0")] })),
    ).toBe("T0");
  });
});

describe("flattenAssignments", () => {
  it("concatenates the seven planes in section order", () => {
    const flat = flattenAssignments(
      result({
        entra: [row({ plane: "entra" })],
        billing: [row({ plane: "billing" })],
        exchange: [row({ plane: "exchange" })],
      }),
    );
    // entra first, exchange (3rd section) before billing (7th).
    expect(flat.map((r) => r.plane)).toEqual(["entra", "exchange", "billing"]);
  });
});

describe("sheet builders", () => {
  it("roleAssignmentTable: header + one row per assignment, Service labelled", () => {
    const table = roleAssignmentTable(
      result({
        entra: [row({ plane: "entra", roleName: "Global Administrator", tier: "t0" })],
        exchange: [row({ plane: "exchange", roleName: "Mail Recipients" })],
      }),
    );
    expect(table[0]).toEqual([
      "Service",
      "Role",
      "Scope",
      "Via",
      "State",
      "Tier",
      "Link",
    ]);
    expect(table).toHaveLength(3);
    expect(table[1][0]).toBe("Entra ID");
    expect(table[2][0]).toBe("Exchange Online");
  });

  it("groupMembershipTable: flags as yes/no columns", () => {
    const table = groupMembershipTable(
      result({
        groupMemberships: [
          {
            key: "g1",
            id: "g1",
            displayName: "grp-admins",
            category: "Security",
            isAssignableToRole: true,
            isDynamic: false,
            isOnPremSynced: false,
          },
        ],
      }),
    );
    expect(table[0]).toEqual([
      "Group",
      "Category",
      "Role-assignable",
      "Dynamic",
      "On-prem synced",
      "Link",
    ]);
    expect(table[1]).toEqual([
      "grp-admins",
      "Security",
      "yes",
      "no",
      "no",
      getEntraGroupUrl("g1"),
    ]);
  });

  it("ownedObjectTable: appId folded into name, kind + status + privilege", () => {
    const table = ownedObjectTable(
      result({
        ownership: [
          {
            key: "o1",
            kind: "appRegistration",
            objectId: "obj-1",
            displayName: "My App",
            appId: "app-123",
            status: "enabled",
            privilegeTier: "t1",
            privilegeReasons: ["Application.ReadWrite.All"],
          },
          {
            key: "o2",
            kind: "servicePrincipal",
            objectId: "obj-2",
            displayName: "Unread App",
            appId: "app-456",
          },
          { key: "o3", kind: "group", objectId: "grp-1", displayName: "Group" },
          {
            key: "o4",
            kind: "servicePrincipal",
            objectId: "obj-4",
            displayName: "Plain App",
            appId: "app-789",
            privilegeTier: null,
            privilegeReasons: [],
          },
        ],
      }),
    );
    expect(table[0]).toEqual([
      "Name",
      "Kind",
      "Detail",
      "Status",
      "Privilege",
      "Link",
    ]);
    expect(table[1]).toEqual([
      "My App (app-123)",
      "App registration",
      "",
      "Enabled",
      "T1 — Application.ReadWrite.All",
      getEntraAppRegistrationUrl("app-123"),
    ]);
    // An app whose tier is unknown says so; a group carries no privilege.
    expect(table[2][4]).toBe("Unknown");
    expect(table[3][4]).toBe("");
    // Nothing tiered is a fact, not "Unclassified" (decision 75).
    expect(table[4][4]).toBe("No tiered permissions");
  });

  it("appPermissionTable: the page's tier text on application rows, blank on delegated", () => {
    const grant = (over: Partial<AppPermissionGrant>): AppPermissionGrant => ({
      key: "k",
      permissionType: "application",
      permission: "X",
      resourceId: "r",
      resourceDisplayName: "API",
      tier: null,
      ...over,
    });
    const table = appPermissionTable(
      result({
        appPermissions: [grant({ tier: "t0" }), grant({ tier: null }), grant({ tier: undefined })],
        delegatedGrants: [grant({ permissionType: "delegated", consentType: "AllPrincipals" })],
      }),
    );
    expect(table.slice(1).map((r) => r[5])).toEqual(["T0", "Unclassified", "Unknown", ""]);
  });
});

describe("resourceLink", () => {
  it("passes through a resolved scopeUrl (SharePoint / Fabric)", () => {
    expect(
      resourceLink(
        row({ plane: "sharepoint", scopeUrl: "https://c.sharepoint.com/sites/x" }),
      ),
    ).toBe("https://c.sharepoint.com/sites/x");
  });

  it("builds an Azure portal deep-link for a resource-hierarchy scope", () => {
    expect(
      resourceLink(
        row({
          plane: "azure",
          scopeLevel: "resourceGroup",
          scopeId: "/subscriptions/sub-1/resourceGroups/rg-1",
        }),
      ),
    ).toBe(
      "https://portal.azure.com/#@/resource/subscriptions/sub-1/resourceGroups/rg-1",
    );
  });

  it("is empty for scopes with no distinct resource (tenant role, Exchange)", () => {
    expect(resourceLink(row({ plane: "entra", scopeLevel: "tenant" }))).toBe("");
    expect(
      resourceLink(row({ plane: "exchange", scopeLevel: "exchangeOrganization" })),
    ).toBe("");
    expect(
      resourceLink(row({ plane: "azure", scopeLevel: "managementGroup" })),
    ).toBe("");
  });
});

describe("ownedObjectLink", () => {
  it("links each kind, and is empty for an app with no appId", () => {
    expect(
      ownedObjectLink({
        key: "g",
        kind: "group",
        objectId: "grp-9",
        displayName: "g",
      }),
    ).toBe(getEntraGroupUrl("grp-9"));
    expect(
      ownedObjectLink({
        key: "a",
        kind: "appRegistration",
        objectId: "obj",
        displayName: "a",
      }),
    ).toBe("");
  });
});

describe("ACCESS_CSV_COLUMNS", () => {
  it("produces a header row and one line per assignment, Azure on its own tier scale", () => {
    const csv = toCsvString(ACCESS_CSV_COLUMNS, [
      row({
        plane: "azure",
        roleId: AZURE_L1_ROLE,
        roleName: "Contributor",
        scopeLevel: "subscription",
        scopeId: "/subscriptions/sub-1",
        scopeName: "Prod",
        via: { kind: "group", groupId: "g1", groupName: "Ops" },
        state: "active-permanent",
      }),
    ]);
    const [header, line] = csv.split("\n");
    expect(header).toBe("Service;Role;Scope;Via;State;Tier;Link");
    expect(line).toBe(
      "Azure RBAC;Contributor;Subscription: Prod;via Ops;Active;Azure Level 1 · operates the workload;https://portal.azure.com/#@/resource/subscriptions/sub-1",
    );
  });
});
