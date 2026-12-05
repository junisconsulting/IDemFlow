/**
 * The tier rules as pure functions (spec test seam "Rules"): facts in, entries out, on small
 * hand-made facts so each test shows one rule. The generated data is pinned separately in
 * roleTiering.test.ts.
 */
import { describe, expect, it } from "vitest";
import { classifyApplicationPermission } from "./applicationRules";
import { classifyAzureRole } from "./azureRules";
import { classifyEntraRole } from "./entraRules";
import { applyException, validateExceptions } from "./exceptions";
import { readAzureFacts, readEntraFacts, readApplicationPermissionFacts, type JsonGet } from "./facts";
import { azureMatch } from "./match";
import { buildTierData, summarize, validateInputs, type TierExceptions, type TierFacts, type TierLists } from "./generate";
import { MICROSOFT_GRAPH_APP_ID } from "./types";
import type { ApplicationPermissionFact, AzureRoleFact, EntraActionFact, EntraActionLists, GraphPathLists } from "./types";

const ENTRA_LISTS: EntraActionLists = {
  t0: [{ category: "grantsRoles", action: "microsoft.directory/roleAssignments/allProperties/allTasks", reason: "r" }],
  preconditions: [{ precondition: "azureGroup", action: "microsoft.directory/groups/members/update", reason: "r" }],
  sensitive: [{ action: "microsoft.directory/auditLogs/allProperties/read", reason: "r" }],
  narrow: [{ action: "microsoft.azure.print/*", reason: "r" }],
  ignored: [{ action: "microsoft.azure.supportTickets/allEntities/allTasks", reason: "r" }],
};
const CATALOG = new Map<string, EntraActionFact>(
  [
    { name: "microsoft.directory/users/standard/read", verb: "GET", isPrivileged: false },
    { name: "microsoft.directory/groups/members/update", verb: "PATCH", isPrivileged: false },
    { name: "microsoft.directory/auditLogs/allProperties/read", verb: "GET", isPrivileged: true },
  ].map((a) => [a.name.toLowerCase(), a]),
);
const role = (actions: string[], ownObjectsOnly = false) => ({
  id: "11111111-1111-1111-1111-111111111111",
  name: "Test Role",
  description: "",
  permissions: [{ actions, ownObjectsOnly }],
});

describe("Entra rules", () => {
  it("rates a role T0 through a T0 category, with the matched action", () => {
    const r = classifyEntraRole(role(["microsoft.directory/roleAssignments/allProperties/allTasks"]), CATALOG, ENTRA_LISTS);
    expect(r.tier).toBe("t0");
    expect(r.explanation[0]).toMatchObject({ rule: "t0:grantsRoles", matchedCount: 1 });
  });

  it("counts actions on the holder's own objects for no rule (decision 49)", () => {
    const r = classifyEntraRole(
      role(["microsoft.directory/roleAssignments/allProperties/allTasks", "microsoft.directory/groups/members/update", "microsoft.directory/auditLogs/allProperties/read"], true),
      CATALOG,
      ENTRA_LISTS,
    );
    expect(r).toMatchObject({ tier: "t2", sensitiveDataAccess: false, explanation: [{ rule: "t2:ownObjectsOnly" }] });
    expect(r.takeoverPreconditions).toBeUndefined();
  });

  it("rates a write T1 with its precondition, a sensitive read T1, a narrow write and reads T2 (decision 23)", () => {
    const write = classifyEntraRole(role(["microsoft.directory/groups/members/update"]), CATALOG, ENTRA_LISTS);
    expect(write).toMatchObject({ tier: "t1", takeoverPreconditions: ["azureGroup"] });
    const sensitive = classifyEntraRole(role(["microsoft.directory/auditLogs/allProperties/read"]), CATALOG, ENTRA_LISTS);
    expect(sensitive).toMatchObject({ tier: "t1", sensitiveDataAccess: true });
    const narrow = classifyEntraRole(role(["microsoft.azure.print/printers/allProperties/allTasks"]), CATALOG, ENTRA_LISTS);
    expect(narrow.tier).toBe("t2");
    expect(narrow.explanation[0].rule).toBe("t2:narrowFeature");
    expect(classifyEntraRole(role(["microsoft.directory/users/standard/read"]), CATALOG, ENTRA_LISTS).tier).toBe("t2");
  });

  it("judges an action outside the catalog by its name (decision 48)", () => {
    expect(classifyEntraRole(role(["microsoft.foo/bar/read"]), CATALOG, ENTRA_LISTS).tier).toBe("t2");
    expect(classifyEntraRole(role(["microsoft.foo/bar/allTasks"]), CATALOG, ENTRA_LISTS).tier).toBe("t1");
  });

  it("leaves a role without actions, or with ignored actions only, Unclassified (decisions 23, 50)", () => {
    expect(classifyEntraRole(role([]), CATALOG, ENTRA_LISTS).tier).toBeNull();
    expect(classifyEntraRole(role(["microsoft.azure.supportTickets/allEntities/allTasks"]), CATALOG, ENTRA_LISTS).explanation[0].rule).toBe(
      "unclassified:onlyIgnoredActions",
    );
  });
});

const GRAPH_LISTS: GraphPathLists = {
  t0: [
    { category: "grantsRoles", method: "POST", path: "/rolemanagement/directory/roleassignments", reason: "r" },
    { category: "impersonatesWorkloads", permission: "Application.ReadWrite.All", reason: "r" },
  ],
  preconditions: [{ precondition: "azureGroup", method: "POST", path: "/groups/{id}/members/$ref", reason: "r" }],
  sensitive: [{ method: "GET", path: "/users/{id}/messages", reason: "r" }],
  narrow: [],
  readOnlyPost: [{ path: "*/checkmembergroups", reason: "r" }],
};
const permission = (name: string, paths: ApplicationPermissionFact["paths"], pathsFrom: ApplicationPermissionFact["pathsFrom"] = "application") => ({
  resourceAppId: "00000003-0000-0000-c000-000000000000",
  id: "22222222-2222-2222-2222-222222222222",
  name,
  description: "",
  paths,
  pathsFrom,
});

describe("Application permission rules", () => {
  it("matches the curated lists only on least-privileged paths, writes on every path (decision 15)", () => {
    const notLeast = permission("X.ReadWrite.All", [{ methods: ["POST"], path: "/rolemanagement/directory/roleassignments", least: false }]);
    expect(classifyApplicationPermission(notLeast, GRAPH_LISTS)).toMatchObject({ tier: "t1" });
    const least = permission("RoleManagement.ReadWrite.Directory", [{ methods: ["GET", "POST"], path: "/rolemanagement/directory/roleassignments", least: true }]);
    expect(classifyApplicationPermission(least, GRAPH_LISTS).tier).toBe("t0");
  });

  it("matches a permission named directly", () => {
    const p = permission("Application.ReadWrite.All", [{ methods: ["GET"], path: "/applications", least: false }]);
    expect(classifyApplicationPermission(p, GRAPH_LISTS).explanation[0]).toMatchObject({ rule: "t0:impersonatesWorkloads" });
  });

  it("sets preconditions and sensitive data, and counts a read-only POST as a read (decision 51)", () => {
    const member = permission("GroupMember.ReadWrite.All", [{ methods: ["POST"], path: "/groups/{id}/members/$ref", least: true }]);
    expect(classifyApplicationPermission(member, GRAPH_LISTS)).toMatchObject({ tier: "t1", takeoverPreconditions: ["azureGroup"] });
    const mail = permission("Mail.Read", [{ methods: ["GET"], path: "/users/{id}/messages", least: true }]);
    expect(classifyApplicationPermission(mail, GRAPH_LISTS)).toMatchObject({ tier: "t1", sensitiveDataAccess: true });
    const check = permission("GroupMember.Read.All", [{ methods: ["POST"], path: "/users/{id}/checkMemberGroups", least: true }]);
    expect(classifyApplicationPermission(check, GRAPH_LISTS).tier).toBe("t2");
  });

  it("says when delegated paths stood in, and leaves a permission without paths Unclassified (decisions 16, 38)", () => {
    const delegated = permission("Y.Read.All", [{ methods: ["GET"], path: "/y", least: true }], "delegated");
    expect(classifyApplicationPermission(delegated, GRAPH_LISTS).explanation.map((f) => f.rule)).toContain("fromDelegatedPaths");
    const none = classifyApplicationPermission(permission("Z.Read.All", [], null), GRAPH_LISTS);
    expect(none).toMatchObject({ tier: null, explanation: [{ rule: "unclassified:noPaths" }] });
    // A T0 entry that names the permission judges it even without paths.
    expect(classifyApplicationPermission(permission("Application.ReadWrite.All", [], null), GRAPH_LISTS).tier).toBe("t0");
  });
});

const AZURE_LISTS = {
  ignored: [{ operation: "Microsoft.Support/*", reason: "r" }],
  takesOverIdentity: [
    { operation: "Microsoft.Compute/virtualMachines/runCommand/action", dataAction: false, kind: "runsCode" as const, reason: "r" },
    { operation: "Microsoft.KeyVault/vaults/secrets/getSecret/action", dataAction: true, kind: "readsSecrets" as const, reason: "r" },
  ],
};
const azure = (block: Partial<AzureRoleFact["permissions"][number]>): AzureRoleFact => ({
  id: "33333333-3333-3333-3333-333333333333",
  name: "Test",
  description: "",
  permissions: [{ actions: [], notActions: [], dataActions: [], notDataActions: [], condition: null, ...block }],
});

describe("Azure rules (ADR 0018)", () => {
  it("rates Owner-like level 0, Contributor-like level 1 with identity takeover, Reader-like level 2", () => {
    expect(classifyAzureRole(azure({ actions: ["*"] }), AZURE_LISTS)).toMatchObject({ level: "0", canTakeOverIdentity: true });
    const contributor = azure({ actions: ["*"], notActions: ["Microsoft.Authorization/*/Write", "Microsoft.Authorization/*/Delete"] });
    expect(classifyAzureRole(contributor, AZURE_LISTS)).toMatchObject({ level: "1", canTakeOverIdentity: true });
    expect(classifyAzureRole(azure({ actions: ["*/read"] }), AZURE_LISTS)).toMatchObject({ level: "2", canTakeOverIdentity: false });
  });

  it("subtracts notDataActions, ignores listed operations, and rates a role without operations level 2", () => {
    const data = azure({ dataActions: ["Microsoft.Storage/x/blobs/read"], notDataActions: ["Microsoft.Storage/x/blobs/read"] });
    expect(classifyAzureRole(data, AZURE_LISTS).level).toBe("2");
    expect(classifyAzureRole(azure({ actions: ["*/read", "Microsoft.Support/*"] }), AZURE_LISTS).level).toBe("2");
    expect(classifyAzureRole(azure({}), AZURE_LISTS).level).toBe("2");
  });

  it("rates role assignment limited by a condition level 1 and flags it (decision 28)", () => {
    const r = classifyAzureRole(
      azure({
        actions: ["Microsoft.Authorization/roleAssignments/write"],
        condition: "((!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})) OR (...))",
      }),
      AZURE_LISTS,
    );
    expect(r).toMatchObject({ level: "1", conditionedAssignments: true });
  });

  it("counts a Key Vault secret read as identity takeover, a storage data read not (decision 30)", () => {
    expect(classifyAzureRole(azure({ dataActions: ["Microsoft.KeyVault/vaults/secrets/getSecret/action"] }), AZURE_LISTS).canTakeOverIdentity).toBe(true);
    expect(classifyAzureRole(azure({ dataActions: ["Microsoft.Storage/x/blobs/read"] }), AZURE_LISTS)).toMatchObject({ level: "1", canTakeOverIdentity: false });
  });
});

describe("Exceptions (decisions 6–8)", () => {
  const base = { tier: "t1" as const, takeoverPreconditions: ["azureGroup" as const], explanation: [] };

  it("wins over the rule, adds preconditions, and says when it changed nothing", () => {
    const tier = applyException(base, { tier: "t0", reason: "why" });
    expect(tier).toMatchObject({ redundant: false, result: { tier: "t0", explanation: [{ rule: "exception", reason: "why" }] } });
    const added = applyException({ ...base, explanation: [{ rule: "t1:writes" }] }, { takeoverPreconditions: ["accessPackage"], reason: "why" });
    // An exception that does not set the tier follows the rule that did (finding 4).
    expect(added.result.explanation.map((f) => f.rule)).toEqual(["t1:writes", "exception"]);
    expect(added.result.takeoverPreconditions).toEqual(["accessPackage", "azureGroup"]);
    expect(applyException(base, { tier: "t1", takeoverPreconditions: ["azureGroup"], reason: "why" }).redundant).toBe(true);
    // tier: null records a review that leaves an entry Unclassified on purpose (decision 17).
    expect(applyException({ tier: null, explanation: [] }, { tier: null, reason: "why" }).redundant).toBe(false);
  });

  it("refuses an exception without reason, with an unknown field, or with a duplicate key", () => {
    const ok = { id: "11111111-1111-1111-1111-111111111111", tier: "t0", reason: "why" };
    expect(() => validateExceptions("entra", "f", [ok])).not.toThrow();
    expect(() => validateExceptions("entra", "f", [{ ...ok, reason: "" }])).toThrow(/reason/);
    expect(() => validateExceptions("entra", "f", [{ ...ok, level: "0" }])).toThrow(/unknown field/);
    expect(() => validateExceptions("entra", "f", [ok, ok])).toThrow(/duplicate/);
    expect(() => validateExceptions("application", "f", [ok])).toThrow(/resourceAppId/);
  });
});

const EMPTY_LISTS: TierLists = {
  entra: { t0: [], preconditions: [], sensitive: [], narrow: [], ignored: [] },
  graph: { t0: [], preconditions: [], sensitive: [], narrow: [], readOnlyPost: [] },
  azure: { ignored: [], takesOverIdentity: [] },
};
const NO_EXCEPTIONS: TierExceptions = { entra: [], application: [], azure: [] };

describe("Generator", () => {
  const facts: TierFacts = {
    entra: { roles: [role(["microsoft.directory/users/standard/read"])], catalog: [...CATALOG.values()] },
    application: [permission("Z.Read.All", [], null)],
    azure: [azure({ actions: ["*/read"] })],
  };

  it("reports a stale exception and keeps Unclassified entries with their reason", () => {
    const stale = { ...NO_EXCEPTIONS, entra: [{ id: "99999999-9999-9999-9999-999999999999", name: "Gone", tier: "t0" as const, reason: "why" }] };
    const out = buildTierData(facts, EMPTY_LISTS, stale);
    expect(out.report.stale).toEqual([{ kind: "entra", key: "99999999-9999-9999-9999-999999999999", name: "Gone" }]);
    expect(out.applicationPermissions[0]).toMatchObject({ tier: null, resourceAppId: "00000003-0000-0000-c000-000000000000" });
    expect(out.entraRoles[0].documentationUri).toMatch(/#test-role$/);
  });

  it("fails on an invalid list before anything is read", () => {
    const bad = { ...EMPTY_LISTS, entra: { ...EMPTY_LISTS.entra, t0: [{ category: "nope", action: "a", reason: "r" }] } } as unknown as TierLists;
    expect(() => validateInputs(bad, NO_EXCEPTIONS)).toThrow(/category/);
  });

  it("lists permissions whose name says they write but that the rules leave Unclassified or T2 only reads (decision 17)", () => {
    const withWrites: TierFacts = {
      ...facts,
      application: [
        { ...permission("Z.ReadWrite.All", [], null), id: "22222222-2222-2222-2222-000000000001" },
        { ...permission("Y.Delete.All", [{ methods: ["GET"], path: "/y", least: true }]), id: "22222222-2222-2222-2222-000000000002" },
        { ...permission("Z.Read.All", [], null), id: "22222222-2222-2222-2222-000000000003" },
      ],
    };
    expect(buildTierData(withWrites, EMPTY_LISTS, NO_EXCEPTIONS).report.writesByName).toEqual(["Y.Delete.All", "Z.ReadWrite.All"]);
    const reviewed = { ...NO_EXCEPTIONS, application: [{ resourceAppId: MICROSOFT_GRAPH_APP_ID, id: "22222222-2222-2222-2222-000000000002", tier: "t2" as const, reason: "why" }] };
    const out = buildTierData(withWrites, EMPTY_LISTS, reviewed).report;
    expect(out.writesByName).toEqual(["Z.ReadWrite.All"]);
    // A review that agrees with the rules is recorded, not redundant.
    expect(out.redundant).toEqual([]);
  });

  it("reports an exception whose preconditions have no effect, and an Azure takeover change as a tier change (findings 2, 8)", () => {
    const idle = { ...NO_EXCEPTIONS, entra: [{ id: role([]).id, takeoverPreconditions: ["accessPackage" as const], reason: "why" }] };
    expect(buildTierData(facts, EMPTY_LISTS, idle).report.redundant).toEqual([{ kind: "entra", key: role([]).id, name: "Test Role" }]);
    const next = buildTierData(facts, EMPTY_LISTS, NO_EXCEPTIONS);
    const md = summarize({ azureRoles: [{ id: azure({}).id, name: "Test", level: "2", canTakeOverIdentity: true }] }, next, next.report);
    expect(md).toContain("| Azure role | Test | Level 2 · takes over an identity | Level 2 |");
  });

  it("orders the pull request summary: tier changes, Unclassified, new, removed, warnings (decision 43)", () => {
    const next = buildTierData(facts, EMPTY_LISTS, NO_EXCEPTIONS);
    const previous = { entraRoles: [{ id: role([]).id, name: "Test Role", tier: "t1" }], azureRoles: [{ id: "gone", name: "Old", level: "0" }] };
    const md = summarize(previous, next, { ...next.report, stale: [{ kind: "azure", key: "k", name: "Stale one" }] });
    const at = (s: string) => md.indexOf(s);
    expect(at("## Tier changes")).toBeLessThan(at("## Unclassified"));
    expect(at("## Unclassified")).toBeLessThan(at("## New entries"));
    expect(at("## New entries")).toBeLessThan(at("## Removed entries"));
    expect(at("## Removed entries")).toBeLessThan(at("## Warnings"));
    expect(md).toContain("| Entra role | Test Role | T1 | T2 |");
    expect(md).toContain("Stale exception");
  });
});

describe("Parsers", () => {
  it("lets an Azure \"/*/\" segment also match a single slash, as ARM does (decision 52)", () => {
    expect(azureMatch("Microsoft.ManagedIdentity/userAssignedIdentities/*/assign/action", "Microsoft.ManagedIdentity/userAssignedIdentities/assign/action")).toBe(true);
    expect(azureMatch("a/*/b", "a/x/y/b")).toBe(true);
    expect(azureMatch("a/*/b", "ab")).toBe(false);
  });

  const appRoles = async () => ({ appRoles: [{ id: "A", value: "X.Read.All", allowedMemberTypes: ["Application"], description: "" }] });
  const devx = (marker: string, schemeKeys = ["Application"]) => async () => ({
    permissions: { "X.Read.All": { pathSets: [{ schemeKeys, methods: ["GET"], paths: { "/x": marker } }] } },
  });

  it("reads devx least-privilege markers per scheme (decision 15)", async () => {
    const [least] = await readApplicationPermissionFacts(appRoles, devx("least=DelegatedWork,Application"));
    expect(least).toMatchObject({ pathsFrom: "application", paths: [{ path: "/x", least: true }] });
    const [notLeast] = await readApplicationPermissionFacts(appRoles, devx("least=DelegatedWork"));
    expect(notLeast.paths[0].least).toBe(false);
  });

  it("fails when no Microsoft Graph permission has application paths, a changed devx format (decision 44)", async () => {
    await expect(readApplicationPermissionFacts(appRoles, async () => ({ permissions: {} }))).rejects.toThrow(/no Microsoft Graph permission has application paths/);
  });
});

describe("Fact reads fail whole (decision 44)", () => {
  const fails: JsonGet = async () => ({ value: [{ templateId: 1 }] });
  it("throws on a changed format instead of returning partial facts", async () => {
    await expect(readEntraFacts(fails)).rejects.toThrow(/unexpected format/);
    await expect(readApplicationPermissionFacts(async () => ({}), async () => ({}))).rejects.toThrow(/unexpected format/);
    await expect(readAzureFacts(async () => ({ value: [] }))).rejects.toThrow(/no roles/);
  });

  it("fails on a role permission condition it does not know (decision 49)", async () => {
    const get: JsonGet = async () => ({
      value: [{ id: "a", templateId: "a", displayName: "New", rolePermissions: [{ allowedResourceActions: [], condition: "$Something" }] }],
    });
    await expect(readEntraFacts(get)).rejects.toThrow(/unknown condition/);
  });

  it("resolves inherited Entra actions", async () => {
    const get: JsonGet = async (url) =>
      url.includes("resourceNamespaces/")
        ? { value: [{ name: "microsoft.directory/a/read" }] }
        : url.includes("resourceNamespaces")
          ? { value: [{ id: "microsoft.directory", name: "microsoft.directory" }] }
          : {
              value: [
                { id: "a", templateId: "a", displayName: "Parent", rolePermissions: [{ allowedResourceActions: ["x/read"] }] },
                { id: "b", templateId: "b", displayName: "Child", rolePermissions: [{ allowedResourceActions: [] }], inheritsPermissionsFrom: [{ id: "a" }] },
              ],
            };
    const { roles } = await readEntraFacts(get);
    expect(roles.find((r) => r.name === "Child")?.permissions.flatMap((p) => p.actions)).toEqual(["x/read"]);
  });
});
