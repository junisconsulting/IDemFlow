import { describe, expect, it } from "vitest";
import { DEFAULT_GROUP_NAMING_CONVENTION } from "@/lib/naming";
import { MICROSOFT_GRAPH_APP_ID, openedBy } from "@/lib/tiering/roleTiering";
import {
  type AppRegistration,
  azureCountedRows,
  buildT0Protection,
  protectionKpis,
  graphPermissionHolders,
  type DirectoryPrincipal,
  type GroupRef,
  type NamingInput,
  type ProtectionRow,
  type Read,
  type RoleGrant,
  type T0ProtectionFacts,
} from "@/lib/tiering/t0Protection";
import type { CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import { selectHdpTargets } from "@/lib/tiering/hdpSelection";
import type { CaPolicy } from "@/types/conditionalAccess";

// Real ids from the repository's tier data (src/data/tiering).
/** Global Administrator, T0. */
const T0_ROLE = "62e90394-69f5-4237-9190-012177145e10";
/** Helpdesk Administrator, T1. */
const T1_ROLE = "729827e3-9c14-49f7-bb1b-9608f156bbb8";
/** Directory Readers, T2. */
const T2_ROLE = "88d8e3e3-8f55-4a1e-953a-9b9898b8876b";
/** Owner, Azure Level 0. */
const AZ_L0 = "8e3af657-a8ff-443c-a75c-2fe8c4bcb635";
/** Reader, Azure Level 2. */
const AZ_L2 = "acdd72a7-3385-48ef-bd42-f606fba81ae7";
/** RoleManagement.ReadWrite.Directory, T0. */
const GRAPH_T0 = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
/** Mail.Read, T1. */
const GRAPH_T1 = "810c84a8-4a9e-49e6-bf7d-12d183f40d01";
/** User.Read.All, T2. */
const GRAPH_T2 = "df021288-bdef-4463-88db-98f22de89214";

/** Custom roles as `judgeCustomRole` rates them (ADR 0025): T0 through a consent policy, Unclassified, Unknown. */
const CUSTOM_T0: CustomRoleVerdict = { roleId: "c-t0", displayName: "Consent delegate", tier: "t0", policy: "Grant anything", reason: "Can grant …" };
const CUSTOM_PLAIN: CustomRoleVerdict = { roleId: "c-plain", displayName: "Helper", tier: null, reason: "No tenant-wide consent action." };
const CUSTOM_UNKNOWN: CustomRoleVerdict = { roleId: "c-unknown", displayName: "Blind", tier: undefined, reason: "The app consent policy p could not be read: 403" };

const ok = <T>(value: T): Read<T> => ({ ok: true, value });
const failed = (reason: string, unlicensed?: boolean): Read<never> => ({ ok: false, reason, ...(unlicensed ? { unlicensed } : {}) });
const user = (id: string): DirectoryPrincipal => ({ "@odata.type": "#microsoft.graph.user", id, displayName: id, userPrincipalName: `${id}@x` });
const group = (id: string): DirectoryPrincipal => ({ "@odata.type": "#microsoft.graph.group", id, displayName: id });
const servicePrincipal = (id: string): DirectoryPrincipal => ({ "@odata.type": "#microsoft.graph.servicePrincipal", id, displayName: id });
const grant = (principal: DirectoryPrincipal, roleDefinitionId: string, extra: Partial<RoleGrant> = {}): RoleGrant => ({
  principalId: principal.id,
  roleDefinitionId,
  directoryScopeId: "/",
  principal,
  ...extra,
});
/** A role-assignable group as a user's memberOf or ownedObjects read returns it. */
const ra = (id: string): GroupRef => ({ id, displayName: id, isAssignableToRole: true });
/** The per-user group reads (decision 87) for these users; a user given no groups has none. */
const groupsOf = (
  users: string[],
  memberOf: Record<string, GroupRef[] | string> = {},
  ownedObjects: Record<string, GroupRef[] | string> = {},
): Pick<T0ProtectionFacts, "memberOf" | "ownedObjects"> => ({
  memberOf: ok(new Map(users.map((u) => [u, memberOf[u] ?? []] as const))),
  ownedObjects: ok(new Map(users.map((u) => [u, ownedObjects[u] ?? []] as const))),
});
const policy = (displayName: string, includeGroups: string[], excludeGroups: string[] = []): CaPolicy =>
  ({ id: displayName, displayName, conditions: { users: { includeGroups, excludeGroups } } }) as unknown as CaPolicy;

/** Every source read and empty; tests override what they need. */
function facts(over: Partial<T0ProtectionFacts> = {}): T0ProtectionFacts {
  return {
    caPolicies: ok([]),
    caGroups: ok(new Map()),
    prefixGroups: ok([]),
    activeRoles: ok([]),
    activeInstances: ok([]),
    eligibleRoles: ok([]),
    customRoles: ok([]),
    members: ok(new Map()),
    owners: ok(new Map()),
    groupEligibility: ok(new Map()),
    memberOf: ok(new Map()),
    ownedObjects: ok(new Map()),
    scopeNames: new Map(),
    graphPermissions: ok([]),
    servicePrincipalApps: ok(new Map()),
    microsoftServicePrincipals: new Map(),
    appOwners: ok(new Map()),
    hdp: { users: ok(new Set()), groups: ok(new Set()), applications: ok(new Set()), servicePrincipals: ok(new Set()) },
    roleUserSync: ok(new Map()),
    azure: ok([]),
    azurePreconditions: ok({ reaching: [], others: [] }),
    ...over,
  };
}

const NAMING: NamingInput = { convention: DEFAULT_GROUP_NAMING_CONVENTION };
const build = (over: Partial<T0ProtectionFacts> = {}, naming: NamingInput = NAMING) => buildT0Protection(facts(over), naming);
const row = (rows: ProtectionRow[], id: string) => rows.find((r) => r.id === id);

describe("(a) groups in Conditional Access", () => {
  it("lists included and excluded groups with the policy, and judges them by isAssignableToRole", () => {
    const { rows } = build({
      caPolicies: ok([policy("Block legacy", ["g1"], ["g2"]), policy("Require MFA", [], ["g1", "gone"])]),
      caGroups: ok(
        new Map([
          ["g1", { id: "g1", displayName: "CA Users", isAssignableToRole: false }],
          ["g2", { id: "g2", displayName: "Break Glass", isAssignableToRole: true }],
        ]),
      ),
      hdp: { ...facts().hdp, groups: ok(new Set(["g2"])) },
    });
    expect(row(rows, "g1")).toMatchObject({
      tier: "t0",
      listedBecause: ["Conditional Access: Block legacy (included)", "Conditional Access: Require MFA (excluded)"],
      roleAssignment: { state: "no" },
      hardDeletion: { state: "no" },
    });
    expect(row(rows, "g2")).toMatchObject({ roleAssignment: { state: "yes" }, hardDeletion: { state: "yes" } });
    // A deleted group a policy still names is nothing to protect.
    expect(row(rows, "gone")).toBeUndefined();
  });

  it("orders rows by severity: open takeover path, unknown, Hard Deletion Protection only, protected (spec t0-protection-tasks, decision 20)", () => {
    const { rows } = build({
      caPolicies: ok([policy("P", ["a-ok", "b-hd", "c-open", "d-unread"])]),
      caGroups: ok(
        new Map([
          ["a-ok", { id: "a-ok", displayName: "A", isAssignableToRole: true }],
          ["b-hd", { id: "b-hd", displayName: "B", isAssignableToRole: true }],
          ["c-open", { id: "c-open", displayName: "C", isAssignableToRole: false }],
          ["d-unread", { id: "d-unread", unreadable: "403" }],
        ]),
      ),
      hdp: { ...facts().hdp, groups: ok(new Set(["a-ok", "c-open", "d-unread"])) },
    });
    expect(rows.map((r) => r.id)).toEqual(["c-open", "d-unread", "b-hd", "a-ok"]);
  });

  it("gives a dynamic group its own sentence (decision 62)", () => {
    const { rows } = build({
      caPolicies: ok([policy("P", ["d"])]),
      caGroups: ok(new Map([["d", { id: "d", displayName: "All staff", groupTypes: ["DynamicMembership"] }]])),
    });
    expect(row(rows, "d")).toMatchObject({ roleAssignment: { state: "no" }, dynamic: true });
  });

  it("shows an unreadable group as unknown with its reason, never unprotected", () => {
    const { rows } = build({
      caPolicies: ok([policy("P", ["u"])]),
      caGroups: ok(new Map([["u", { id: "u", unreadable: "Throttled" }]])),
    });
    expect(row(rows, "u")).toMatchObject({ displayName: null, roleAssignment: { state: "unknown", reason: expect.stringContaining("Throttled") } });
  });

  it("turns a failed policy read into a note and keeps the other sources' rows", () => {
    const result = build({
      caPolicies: failed("Policy.Read.All missing"),
      prefixGroups: ok([{ id: "n1", displayName: "grp-az-lz-pay-prod-owner", isAssignableToRole: true }]),
    });
    expect(result.notes).toEqual([{ label: "Groups in Conditional Access policies", reason: "Policy.Read.All missing" }]);
    expect(row(result.rows, "n1")).toBeDefined();
  });
});

describe("(b) groups with Azure rights that control access or take over an identity at a management group", () => {
  it("keeps counted Azure roles at management groups only (decision 56)", () => {
    const mg = "/providers/Microsoft.Management/managementGroups/root";
    const rows = azureCountedRows([
      { principalId: "a", roleDefGuid: AZ_L0, scope: mg },
      { principalId: "b", roleDefGuid: AZ_L2, scope: mg },
      { principalId: "c", roleDefGuid: AZ_L0, scope: "/subscriptions/s1" },
    ]);
    expect(rows).toEqual([{ principalId: "a", roleDefGuid: AZ_L0, scope: mg, managementGroupId: "root" }]);
  });

  it("names the role and the management group", () => {
    const { rows } = build({
      azure: ok([
        {
          group: { id: "az1", displayName: "Platform Owners", isAssignableToRole: false },
          roleDefinitionId: AZ_L0,
          managementGroupId: "root",
          managementGroupName: "Tenant Root Group",
        },
      ]),
    });
    expect(row(rows, "az1")).toMatchObject({ listedBecause: ["Azure: Owner at Tenant Root Group"], roleAssignment: { state: "no" }, hardDeletion: { state: "no" } });
  });

  it("says Azure is still being read, or why it could not be (decision 69)", () => {
    expect(build({ azure: undefined }).notes[0]).toMatchObject({ pending: true });
    expect(build({ azure: failed("No Reader at the root") }).notes[0]).toMatchObject({ reason: "No Reader at the root" });
    expect(build({ azure: failed("No Reader at the root") }).notes[0].signInRequired).toBeUndefined();
    // Decision 10b: a silent-only read that needs a sign-in keeps that fact for the start page.
    expect(build({ azure: { ok: false, reason: "Sign in", signInRequired: true } }).notes[0]).toMatchObject({ signInRequired: true });
  });
});

describe("(c) T0 groups by naming convention", () => {
  it("lists only names the convention rates T0", () => {
    const { rows } = build({
      prefixGroups: ok([
        { id: "o", displayName: "grp-az-lz-pay-prod-owner", isAssignableToRole: false },
        { id: "r", displayName: "grp-az-lz-pay-prod-reader", isAssignableToRole: false },
      ]),
    });
    expect(row(rows, "o")?.listedBecause).toEqual(["Naming convention: T0 (az owner)"]);
    expect(row(rows, "r")).toBeUndefined();
  });

  it("waits for the instance's convention instead of using the shipped one", () => {
    const result = build(
      { prefixGroups: ok([{ id: "o", displayName: "grp-az-lz-pay-prod-owner" }]) },
      { hold: "Reading this instance's settings…", pending: true },
    );
    expect(result.rows).toEqual([]);
    expect(result.notes[0]).toMatchObject({ label: "T0 groups by naming convention", pending: true });
  });

  it("merges a group listed for several reasons into one row", () => {
    const g = { id: "m", displayName: "grp-az-lz-pay-prod-owner", isAssignableToRole: true };
    const { rows } = build({ prefixGroups: ok([g]), caPolicies: ok([policy("P", [], ["m"])]), caGroups: ok(new Map([["m", g]])) });
    expect(rows).toHaveLength(1);
    expect(rows[0].listedBecause).toHaveLength(2);
  });
});

describe("(d) admin accounts", () => {
  it("lists an eligible-only account outside any role-assignable group as unprotected", () => {
    const { rows } = build({ eligibleRoles: ok([grant(user("e"), T0_ROLE)]), ...groupsOf(["e"]) });
    expect(row(rows, "e")).toMatchObject({
      kind: "user",
      tier: "t0",
      subtitle: "e@x",
      listedBecause: ["T0 role Global Administrator (eligible)"],
      roleAssignment: { state: "no" },
      hardDeletion: { state: "no" },
    });
  });

  it("protects a member or owner of any role-assignable group, a role holder or not (decision 87)", () => {
    const { rows } = build({
      eligibleRoles: ok([grant(user("m"), T0_ROLE), grant(user("o"), T0_ROLE), grant(user("plain"), T0_ROLE)]),
      ...groupsOf(["m", "o", "plain"], { m: [ra("protection-group")], plain: [{ id: "staff", displayName: "Staff", isAssignableToRole: null }] }, { o: [ra("protection-group")] }),
    });
    expect(row(rows, "m")?.roleAssignment).toEqual({ state: "yes" });
    expect(row(rows, "o")?.roleAssignment).toEqual({ state: "yes" });
    expect(row(rows, "plain")?.roleAssignment).toEqual({ state: "no" });
  });

  it("shows a member also eligible for a role-assignable group that holds no role, such as the protection group, as unknown (decision 92)", () => {
    const result = build({
      eligibleRoles: ok([grant(user("a"), T0_ROLE), grant(user("b"), T0_ROLE)]),
      ...groupsOf(["a", "b"], { a: [ra("protection-group")], b: [ra("protection-group")] }),
      groupEligibility: ok(new Map([["protection-group", [{ principalId: "a", accessId: "member", principal: user("a") }]]])),
    });
    expect(row(result.rows, "a")?.roleAssignment).toEqual({
      state: "unknown",
      reason:
        "Member of protection-group and eligible for it through PIM for Groups: IDemFlow cannot tell a standing membership from an activation.",
    });
    expect(row(result.rows, "b")?.roleAssignment).toEqual({ state: "yes" });
    // Unknown, never "no": the KPI counts it as unknown.
    expect(protectionKpis(result).unprotectedAccounts).toEqual({ count: 0, unknown: 1, complete: true });
  });

  it("shows a member or owner also eligible for the same group as unknown, a standing one as protected (decisions 86, 92)", () => {
    const facts = {
      activeRoles: ok([grant(group("rg"), T1_ROLE)]),
      members: ok(new Map([["rg", [user("act"), user("plain")]]])),
      owners: ok(new Map([["rg", [user("actown")]]])),
      ...groupsOf(["act", "plain", "actown"], { act: [ra("rg")], plain: [ra("rg")] }, { actown: [ra("rg")] }),
    };
    const { rows } = build({
      ...facts,
      groupEligibility: ok(
        new Map([
          [
            "rg",
            [
              { principalId: "act", accessId: "member", principal: user("act") },
              { principalId: "actown", accessId: "owner", principal: user("actown") },
              // Eligible as owner only: the standing membership still counts.
              { principalId: "plain", accessId: "owner", principal: user("plain") },
            ],
          ],
        ]),
      ),
    });
    expect(row(rows, "act")?.roleAssignment).toMatchObject({ state: "unknown", reason: expect.stringMatching(/^Member of rg and eligible for it/) });
    expect(row(rows, "actown")?.roleAssignment).toMatchObject({ state: "unknown", reason: expect.stringMatching(/^Owner of rg and eligible for it/) });
    expect(row(rows, "plain")?.roleAssignment).toEqual({ state: "yes" });

    // The group's eligibility unread: whether the membership is an activation is unknown.
    const unread = build({ ...facts, groupEligibility: ok(new Map([["rg", "Throttled"]])) });
    expect(row(unread.rows, "plain")?.roleAssignment).toMatchObject({ state: "unknown", reason: expect.stringContaining("Throttled") });
  });

  it("counts only a permanently active role: never an activation or an end date (decision 29)", () => {
    const { rows } = build({
      activeRoles: ok([grant(user("perm"), T0_ROLE), grant(user("act"), T0_ROLE), grant(user("timed"), T0_ROLE), grant(user("none"), T0_ROLE)]),
      ...groupsOf(["perm", "act", "timed", "none"]),
      activeInstances: ok([
        { principalId: "perm", roleDefinitionId: T0_ROLE, directoryScopeId: "/", assignmentType: "Assigned", memberType: "Direct" },
        { principalId: "act", roleDefinitionId: T0_ROLE, directoryScopeId: "/", assignmentType: "Activated", endDateTime: "2026-12-01T00:00:00Z" },
        { principalId: "timed", roleDefinitionId: T0_ROLE, directoryScopeId: "/", assignmentType: "Assigned", endDateTime: "2027-01-01T00:00:00Z" },
      ]),
    });
    expect(row(rows, "perm")?.roleAssignment).toEqual({ state: "yes" });
    expect(row(rows, "act")?.roleAssignment).toEqual({ state: "no" });
    expect(row(rows, "timed")?.roleAssignment).toEqual({ state: "no" });
    // An active role without a schedule: permanence unknown, so the account is unknown.
    expect(row(rows, "none")?.roleAssignment?.state).toBe("unknown");
  });

  it("without P2 lists active accounts only, treats their roles as standing, and says so (decision 34)", () => {
    const result = build({
      activeRoles: ok([grant(user("a"), T1_ROLE)]),
      activeInstances: failed("P2 required", true),
      eligibleRoles: failed("P2 required", true),
      groupEligibility: failed("P2 required", true),
    });
    expect(result.activeOnly).toBe(true);
    expect(result.notes).toEqual([]);
    expect(row(result.rows, "a")?.roleAssignment).toEqual({ state: "yes" });
  });

  it("gives unknown, never unprotected, when a read behind the verdict failed (decision 33)", () => {
    const unreadableInstances = build({ activeRoles: ok([grant(user("a"), T0_ROLE)]), activeInstances: failed("500") });
    expect(row(unreadableInstances.rows, "a")?.roleAssignment?.state).toBe("unknown");

    const unreadableMemberOf = build({ eligibleRoles: ok([grant(user("e"), T0_ROLE)]), ...groupsOf(["e"]), memberOf: failed("403") });
    expect(row(unreadableMemberOf.rows, "e")?.roleAssignment?.state).toBe("unknown");

    // Decision 87: one account's failed read leaves the others' verdicts intact.
    const oneUserFailed = build({
      eligibleRoles: ok([grant(user("e"), T0_ROLE), grant(user("f"), T0_ROLE)]),
      ...groupsOf(["e", "f"], {}, { e: "Throttled" }),
    });
    expect(row(oneUserFailed.rows, "e")?.roleAssignment).toMatchObject({ state: "unknown", reason: expect.stringContaining("Throttled") });
    expect(row(oneUserFailed.rows, "f")?.roleAssignment).toEqual({ state: "no" });
  });

  it("notes a failed eligibility read but keeps the active accounts", () => {
    const result = build({ activeRoles: ok([grant(user("a"), T0_ROLE)]), eligibleRoles: failed("500") });
    expect(result.notes).toEqual([{ label: "Eligible role assignments", reason: "500", accounts: "partial" }]);
    expect(row(result.rows, "a")).toBeDefined();
  });

  it("lists nothing under (d) when the active assignments cannot be read", () => {
    const result = build({ activeRoles: failed("403"), eligibleRoles: ok([grant(user("e"), T0_ROLE)]) });
    expect(result.rows).toEqual([]);
    expect(result.notes).toEqual([{ label: "Admin accounts", reason: "403", accounts: "unread" }]);
  });

  it("follows role-holding groups: members and owners protected, PIM for Groups eligibles not (decision 63)", () => {
    const { rows } = build({
      activeRoles: ok([grant(group("rg"), T1_ROLE)]),
      members: ok(new Map([["rg", [user("mem"), group("nested")]]])),
      owners: ok(new Map([["rg", [user("own")]]])),
      groupEligibility: ok(new Map([["rg", [{ principalId: "pim", accessId: "member", principal: user("pim") }]]])),
      ...groupsOf(["mem", "own", "pim"], { mem: [ra("rg")] }, { own: [ra("rg")] }),
    });
    expect(row(rows, "mem")).toMatchObject({
      tier: "t1",
      listedBecause: ["Through rg (member): T1 role Helpdesk Administrator (active)"],
      roleAssignment: { state: "yes" },
    });
    expect(row(rows, "own")?.roleAssignment).toEqual({ state: "yes" });
    expect(row(rows, "pim")).toMatchObject({
      listedBecause: ["Through rg (eligible member through PIM for Groups): T1 role Helpdesk Administrator (active)"],
      roleAssignment: { state: "no" },
    });
    expect(row(rows, "nested")).toBeUndefined();
  });

  it("names the administrative unit a role is scoped to", () => {
    const { rows } = build({
      eligibleRoles: ok([grant(user("au"), T1_ROLE, { directoryScopeId: "/administrativeUnits/au1" })]),
      scopeNames: new Map([["au1", "Berlin"]]),
    });
    expect(row(rows, "au")?.listedBecause).toEqual(["T1 role Helpdesk Administrator (eligible, administrative unit Berlin)"]);
  });

  it("rates an account at its highest tier, skips T2 roles and inherited eligibilities", () => {
    const { rows } = build({
      eligibleRoles: ok([
        grant(user("x"), T1_ROLE),
        grant(user("x"), T0_ROLE),
        grant(user("t2"), T2_ROLE),
        grant(user("inh"), T0_ROLE, { memberType: "Group" }),
      ]),
    });
    expect(row(rows, "x")?.tier).toBe("t0");
    expect(row(rows, "t2")).toBeUndefined();
    expect(row(rows, "inh")).toBeUndefined();
  });

  it("lists the holder of a T0 custom role like a T0 built-in role's, naming the role and its consent policy (ADR 0025)", () => {
    const { rows, notes } = build({
      customRoles: ok([CUSTOM_T0, CUSTOM_PLAIN]),
      eligibleRoles: ok([grant(user("c"), "c-t0", { directoryScopeId: "/administrativeUnits/au1" }), grant(user("plain"), "c-plain")]),
      scopeNames: new Map([["au1", "Berlin"]]),
      ...groupsOf(["c"]),
    });
    expect(row(rows, "c")).toMatchObject({
      tier: "t0",
      listedBecause: ["T0 role Consent delegate (custom role, T0 through consent policy Grant anything; eligible, administrative unit Berlin)"],
      roleAssignment: { state: "no" },
    });
    // An Unclassified custom role lists nobody, and nothing is unread.
    expect(row(rows, "plain")).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it("matches a custom role's id in any case, as the reads do", () => {
    const { rows } = build({ customRoles: ok([CUSTOM_T0]), activeRoles: ok([grant(user("c"), "C-T0")]), ...groupsOf(["c"]) });
    expect(row(rows, "c")?.tier).toBe("t0");
  });

  it("names a custom role whose verdict is Unknown, and an unread list of custom roles, instead of counting no holder", () => {
    const unknown = build({ customRoles: ok([CUSTOM_UNKNOWN]), activeRoles: ok([grant(user("a"), "c-unknown"), grant(user("b"), "c-unknown")]) });
    expect(unknown.rows).toEqual([]);
    // Once per role, and only for a role somebody holds.
    expect(unknown.notes).toEqual([{ label: "Custom role Blind", reason: expect.stringContaining("could not be read: 403"), accounts: "partial" }]);
    expect(protectionKpis(unknown).unprotectedAccounts.complete).toBe(false);

    const unread = build({ customRoles: failed("Throttled"), activeRoles: ok([grant(user("a"), "c-t0"), grant(user("ga"), T0_ROLE)]) });
    expect(unread.notes).toEqual([{ label: "Custom roles", reason: expect.stringContaining("Throttled"), accounts: "partial" }]);
    // The built-in roles do not depend on that read.
    expect(unread.rows.map((r) => r.id)).toEqual(["ga"]);
  });

  it("requires Hard Deletion Protection on T0 accounts and only hints at it on T1 (decision 30)", () => {
    const { rows } = build({
      eligibleRoles: ok([grant(user("t0"), T0_ROLE), grant(user("t1"), T1_ROLE)]),
      ...groupsOf(["t0", "t1"], { t0: [ra("pg")], t1: [ra("pg")] }),
    });
    expect(row(rows, "t0")).toMatchObject({ tier: "t0", roleAssignment: { state: "yes" }, hardDeletion: { state: "no" } });
    expect(row(rows, "t1")).toMatchObject({ tier: "t1", roleAssignment: { state: "yes" }, hardDeletion: { state: "no" } });
  });
});

describe("(e) applications and service principals", () => {
  it("selects T0 and T1 Graph application permissions by appRole id, service principals only; a T0 one makes the holder T0", () => {
    const holders = graphPermissionHolders([
      { principalId: "sp1", appRoleId: GRAPH_T0, principalType: "ServicePrincipal", principalDisplayName: "Sync" },
      { principalId: "sp1", appRoleId: GRAPH_T1, principalType: "ServicePrincipal", principalDisplayName: "Sync" },
      { principalId: "sp2", appRoleId: GRAPH_T2, principalType: "ServicePrincipal" },
      { principalId: "sp3", appRoleId: GRAPH_T1, principalType: "ServicePrincipal", principalDisplayName: "Mail" },
      { principalId: "u1", appRoleId: GRAPH_T0, principalType: "User" },
    ]);
    expect(holders).toEqual([
      { id: "sp1", displayName: "Sync", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] },
      { id: "sp3", displayName: "Mail", tier: "t1", permissions: ["Mail.Read"] },
    ]);
    expect(MICROSOFT_GRAPH_APP_ID).toBe("00000003-0000-0000-c000-000000000000");
  });

  it("shows only Hard Deletion Protection, for the service principal and its app registration", () => {
    const result = build({
      graphPermissions: ok([
        { id: "sp1", displayName: "Sync", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] },
        { id: "sp2", displayName: "Vendor", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] },
        { id: "sp3", displayName: "Broken", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] },
      ]),
      servicePrincipalApps: ok(
        new Map<string, AppRegistration>([
          ["sp1", { id: "app1", displayName: "Sync" }],
          ["sp2", null],
          ["sp3", { unreadable: "500" }],
        ]),
      ),
      hdp: { ...facts().hdp, servicePrincipals: ok(new Set(["sp1"])) },
    });
    expect(row(result.rows, "sp1")).toMatchObject({ kind: "servicePrincipal", roleAssignment: null, hardDeletion: { state: "yes" } });
    expect(row(result.rows, "app1")).toMatchObject({ kind: "application", roleAssignment: null, hardDeletion: { state: "no" } });
    expect(result.rows.filter((r) => r.kind === "application")).toHaveLength(1);
    expect(result.notes).toEqual([{ label: "The app registration of Broken", reason: "500", apps: true }]);
  });

  it("lists a T1 Graph permission holder and its app registration as T1, and leaves its owners out of the preconditions (decision 35)", () => {
    const result = build({
      graphPermissions: ok([{ id: "mail", displayName: "Mailer", tier: "t1", permissions: ["Mail.Read"] }]),
      servicePrincipalApps: ok(new Map([["mail", { id: "mail-app", displayName: "Mailer" }]])),
      appOwners: ok(new Map()),
    });
    expect(row(result.rows, "mail")).toMatchObject({ kind: "servicePrincipal", tier: "t1", listedBecause: ["T1 Graph permission Mail.Read"], hardDeletion: { state: "no" } });
    expect(row(result.rows, "mail-app")).toMatchObject({ kind: "application", tier: "t1", listedBecause: ["Its service principal: T1 Graph permission Mail.Read"] });
    // Owners are read for T0 apps only: a T1 app is no "owners not read" finding.
    expect(result.preconditions.findings).toEqual([]);
  });

  it("shows Hard Deletion Protection on a Microsoft-owned service principal as not applicable (decision 36)", () => {
    const { rows } = build({
      graphPermissions: ok([{ id: "ms", displayName: "Microsoft app", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] }]),
      servicePrincipalApps: ok(new Map([["ms", null]])),
      microsoftServicePrincipals: new Map([["ms", true]]),
    });
    expect(row(rows, "ms")).toMatchObject({ hardDeletion: { state: "notApplicable", reason: "Microsoft's own app" } });
  });

  it("judges a service principal whose ownership was not read like any other, and the job skips it (decision 38)", () => {
    const result = build({
      graphPermissions: ok([{ id: "unread", displayName: "Unread app", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] }]),
      servicePrincipalApps: ok(new Map([["unread", null]])),
    });
    expect(row(result.rows, "unread")).toMatchObject({ hardDeletion: { state: "no" }, readUnknown: "Whether Microsoft owns it could not be read." });
    const all = { tiers: { t0: true, t1: true }, kinds: { user: true, group: true, application: true, servicePrincipal: true } };
    const selection = selectHdpTargets(result, all);
    expect(selection.toProtect).toEqual([]);
    expect(selection.skipped).toMatchObject([{ id: "unread", reason: "unreadable", detail: "Whether Microsoft owns it could not be read." }]);
  });
});

describe("(e) service principals holding a T0 directory role (decision 91)", () => {
  it("lists one held directly or through a role-holding group, Hard Deletion Protection only; one with a T1 role as T1 (decision 35)", () => {
    const result = build({
      activeRoles: ok([grant(servicePrincipal("direct"), T0_ROLE), grant(servicePrincipal("t1sp"), T1_ROLE), grant(group("rg"), T0_ROLE), grant(group("t1g"), T1_ROLE)]),
      eligibleRoles: ok([grant(servicePrincipal("elig"), T0_ROLE)]),
      members: ok(new Map([["rg", [servicePrincipal("viagroup")]], ["t1g", [servicePrincipal("viat1")]]])),
      owners: ok(new Map([["rg", []], ["t1g", []]])),
      hdp: { ...facts().hdp, servicePrincipals: ok(new Set(["elig"])) },
    });
    expect(row(result.rows, "direct")).toMatchObject({
      kind: "servicePrincipal",
      tier: "t0",
      listedBecause: ["T0 role Global Administrator (active)"],
      roleAssignment: null,
      hardDeletion: { state: "no" },
    });
    expect(row(result.rows, "elig")).toMatchObject({ listedBecause: ["T0 role Global Administrator (eligible)"], hardDeletion: { state: "yes" } });
    expect(row(result.rows, "viagroup")).toMatchObject({
      kind: "servicePrincipal",
      listedBecause: ["Through rg (member): T0 role Global Administrator (active)"],
      roleAssignment: null,
    });
    expect(row(result.rows, "t1sp")).toMatchObject({ kind: "servicePrincipal", tier: "t1", listedBecause: ["T1 role Helpdesk Administrator (active)"] });
    expect(row(result.rows, "viat1")).toMatchObject({ tier: "t1", listedBecause: ["Through t1g (member): T1 role Helpdesk Administrator (active)"] });
  });

  it("lists one holding a T0 custom role, directly or through a group (ADR 0025)", () => {
    const { rows } = build({
      customRoles: ok([CUSTOM_T0]),
      activeRoles: ok([grant(servicePrincipal("csp"), "c-t0"), grant(group("cg"), "c-t0")]),
      members: ok(new Map([["cg", [servicePrincipal("viacg"), user("cu")]]])),
      owners: ok(new Map([["cg", []]])),
    });
    const role = "T0 role Consent delegate (custom role, T0 through consent policy Grant anything; active)";
    expect(row(rows, "csp")).toMatchObject({ kind: "servicePrincipal", tier: "t0", listedBecause: [role] });
    expect(row(rows, "viacg")?.listedBecause).toEqual([`Through cg (member): ${role}`]);
    expect(row(rows, "cu")).toMatchObject({ kind: "user", tier: "t0" });
  });

  it("lists one that owns a group holding a T0 role like a member one, merged with its (e) row (decision 96)", () => {
    const result = build({
      activeRoles: ok([grant(group("rg"), T0_ROLE)]),
      members: ok(new Map([["rg", []]])),
      owners: ok(new Map([["rg", [servicePrincipal("owner")]]])),
      graphPermissions: ok([{ id: "owner", displayName: "owner", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] }]),
      servicePrincipalApps: ok(new Map([["owner", null]])),
    });
    expect(result.rows.filter((r) => r.id === "owner")).toHaveLength(1);
    expect(row(result.rows, "owner")).toMatchObject({
      kind: "servicePrincipal",
      listedBecause: ["Through rg (owner): T0 role Global Administrator (active)", "T0 Graph permission RoleManagement.ReadWrite.Directory"],
      roleAssignment: null,
      hardDeletion: { state: "no" },
    });
  });

  it("merges it with its (e) row and lists its app registration once", () => {
    const result = build({
      activeRoles: ok([grant(servicePrincipal("sp1"), T0_ROLE)]),
      graphPermissions: ok([{ id: "sp1", displayName: "sp1", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] }]),
      servicePrincipalApps: ok(new Map([["sp1", { id: "app1", displayName: "Sync" }]])),
    });
    expect(result.rows.filter((r) => r.id === "sp1")).toHaveLength(1);
    expect(row(result.rows, "sp1")?.listedBecause).toEqual(["T0 role Global Administrator (active)", "T0 Graph permission RoleManagement.ReadWrite.Directory"]);
    expect(result.rows.filter((r) => r.id === "app1")).toHaveLength(1);
    expect(row(result.rows, "app1")).toMatchObject({
      kind: "application",
      listedBecause: ["Its service principal: T0 role Global Administrator (active)", "Its service principal: T0 Graph permission RoleManagement.ReadWrite.Directory"],
    });
  });

  it("lists its app registration from the role holders' read, none for an app registered elsewhere, and notes an unreadable one", () => {
    const grants = ok([grant(servicePrincipal("own"), T0_ROLE), grant(servicePrincipal("vendor"), T0_ROLE), grant(servicePrincipal("broken"), T0_ROLE)]);
    const result = build({
      activeRoles: grants,
      servicePrincipalApps: ok(
        new Map<string, AppRegistration>([
          ["own", { id: "app-own", displayName: "Own" }],
          ["vendor", null],
          ["broken", { unreadable: "500" }],
        ]),
      ),
    });
    expect(row(result.rows, "app-own")).toMatchObject({ kind: "application", listedBecause: ["Its service principal: T0 role Global Administrator (active)"] });
    expect(result.rows.filter((r) => r.kind === "application")).toHaveLength(1);
    expect(result.notes).toEqual([{ label: "The app registration of broken", reason: "500", apps: true }]);

    // The whole read failed: each service principal's app registration is noted, the rows stay.
    const failedRead = build({ activeRoles: grants, servicePrincipalApps: failed("Throttled") });
    expect(failedRead.rows.filter((r) => r.kind === "servicePrincipal")).toHaveLength(3);
    expect(failedRead.notes.map((n) => n.reason)).toEqual(["Throttled", "Throttled", "Throttled"]);
  });
});

describe("takeover preconditions: the owners of a listed application (ADR 0012)", () => {
  const app = (owners: DirectoryPrincipal[], over: Partial<T0ProtectionFacts> = {}) =>
    build({
      graphPermissions: ok([{ id: "sp", displayName: "HR Sync", tier: "t0", permissions: ["RoleManagement.ReadWrite.Directory"] }]),
      servicePrincipalApps: ok(new Map([["sp", { id: "app", displayName: "HR Sync" }]])),
      appOwners: ok(new Map([["sp", []], ["app", owners]])),
      ...over,
    }).preconditions;

  it("is a finding for an owner outside every role-assignable group and without a permanent role", () => {
    const { findings } = app([user("max")], groupsOf(["max"]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "application", id: "sp", state: "finding", ...openedBy("ownedApp") });
    expect(findings[0].gap[0]).toBe("T0 Graph permission RoleManagement.ReadWrite.Directory");
  });

  it("is none for an owner in a role-assignable group, judged by the rule of the account column", () => {
    expect(app([user("max")], groupsOf(["max"], { max: [ra("protect")] })).findings).toEqual([]);
  });

  it("is none for an owner who holds a permanently active T0 role", () => {
    const max = user("max");
    const preconditions = app([max], {
      ...groupsOf(["max"]),
      activeRoles: ok([grant(max, T0_ROLE)]),
      activeInstances: ok([{ principalId: "max", roleDefinitionId: T0_ROLE, directoryScopeId: "/", assignmentType: "Assigned", memberType: "Direct" }]),
    });
    expect(preconditions.findings).toEqual([]);
  });

  it("is unknown, never a finding, when the owner's groups were not read", () => {
    const { findings } = app([user("max")]);
    expect(findings[0]).toMatchObject({ state: "unknown", advice: [] });
  });

  it("is unknown when the role assignments were not read: an unread role is no 'holds no role'", () => {
    const { findings, notes } = app([user("max")], { ...groupsOf(["max"]), activeRoles: failed("403") });
    expect(findings[0]).toMatchObject({ state: "unknown", advice: [] });
    expect(findings[0].gap.join(" ")).toContain("Whether it holds a permanently active role could not be read: 403");
    // The same read decides which applications are listed at all.
    expect(notes).toContainEqual({ label: "Applications with T0 rights", reason: "403" });
  });

  it("says that the list may be incomplete when the T0 permissions could not be read", () => {
    const { findings, notes } = build({ graphPermissions: failed("403") }).preconditions;
    expect(findings).toEqual([]);
    expect(notes).toEqual([{ label: "Applications with T0 rights", reason: "403" }]);
  });
});

describe("Hard Deletion Protection", () => {
  it("shows a failed Hard Deletion Protection read as unknown, not as a finding", () => {
    const { rows } = build({
      caPolicies: ok([policy("P", ["g"])]),
      caGroups: ok(new Map([["g", { id: "g", displayName: "G", isAssignableToRole: true }]])),
      hdp: { ...facts().hdp, groups: failed("beta property missing") },
    });
    expect(row(rows, "g")).toMatchObject({ hardDeletion: { state: "unknown" } });
  });
});

describe("Hard Deletion Protection on objects synced from on-premises (decision 74)", () => {
  const SYNCED_REASON = "Synced from on-premises: Hard Deletion Protection covers cloud-only users and groups.";

  it("shows a synced group and a synced account as not applicable, with no finding and outside the KPI", () => {
    const result = build({
      caPolicies: ok([policy("P", ["sg", "cg"])]),
      caGroups: ok(
        new Map([
          ["sg", { id: "sg", displayName: "Synced", isAssignableToRole: true, onPremisesSyncEnabled: true }],
          ["cg", { id: "cg", displayName: "Cloud", isAssignableToRole: true, onPremisesSyncEnabled: null }],
        ]),
      ),
      // Listed through a role-holding group whose members read carries its sync state.
      activeRoles: ok([grant(group("rg"), T0_ROLE)]),
      members: ok(new Map([["rg", [{ ...user("su"), onPremisesSyncEnabled: true }]]])),
      owners: ok(new Map([["rg", []]])),
      groupEligibility: ok(new Map([["rg", []]])),
      ...groupsOf(["su"], { su: [ra("rg")] }),
      // A failed read does not turn a synced object unknown: the protection cannot exist for it.
      hdp: { ...facts().hdp, users: failed("beta property missing") },
    });
    expect(row(result.rows, "sg")).toMatchObject({ hardDeletion: { state: "notApplicable", reason: SYNCED_REASON } });
    expect(row(result.rows, "su")).toMatchObject({ hardDeletion: { state: "notApplicable", reason: SYNCED_REASON } });
    expect(row(result.rows, "cg")).toMatchObject({ hardDeletion: { state: "no" } });
    expect(protectionKpis(result).t0WithoutHardDeletion).toEqual({ count: 1, unknown: 0, complete: true });
  });

  it("knows a role holder's sync state from its own read, without any group membership", () => {
    const { rows } = build({ eligibleRoles: ok([grant(user("d"), T0_ROLE)]), ...groupsOf(["d"]), roleUserSync: ok(new Map([["d", true]])) });
    expect(row(rows, "d")).toMatchObject({ roleAssignment: { state: "no" }, hardDeletion: { state: "notApplicable" } });
  });

  it("keeps today's verdict when the role holders' sync state could not be read, and marks it unknown for the job", () => {
    const { rows } = build({ eligibleRoles: ok([grant(user("d"), T0_ROLE)]), ...groupsOf(["d"]), roleUserSync: failed("batch failed") });
    expect(row(rows, "d")).toMatchObject({ roleAssignment: { state: "no" }, hardDeletion: { state: "no" }, readUnknown: "Its sync state could not be read." });
  });

  it("marks no account whose sync state a read answered (spec hard-deletion-protection-job, decision 27)", () => {
    const { rows } = build({
      eligibleRoles: ok([grant(user("d"), T0_ROLE), grant(group("rg"), T0_ROLE)]),
      members: ok(new Map([["rg", [{ ...user("m"), onPremisesSyncEnabled: null }, user("noSyncField")]]])),
      owners: ok(new Map([["rg", []]])),
      ...groupsOf(["d", "m", "noSyncField"]),
      roleUserSync: ok(new Map([["d", false]])),
    });
    expect(row(rows, "d")?.readUnknown).toBeUndefined();
    expect(row(rows, "m")?.readUnknown).toBeUndefined();
    expect(row(rows, "noSyncField")?.readUnknown).toBe("Its sync state could not be read.");
  });

  it("judges an account whose sync state was not read like today, never as not applicable", () => {
    // `$expand=principal` carries no sync state; the account is in no members read.
    const { rows } = build({ eligibleRoles: ok([grant(user("e"), T0_ROLE)]), ...groupsOf(["e"]) });
    expect(row(rows, "e")).toMatchObject({ roleAssignment: { state: "no" }, hardDeletion: { state: "no" } });
  });
});

describe("protectionKpis", () => {
  it("counts T0 objects and accounts, and is incomplete while a source is unread", () => {
    const result = build({
      caPolicies: ok([policy("P", ["g"])]),
      caGroups: ok(new Map([["g", { id: "g", displayName: "G" }]])),
      eligibleRoles: ok([grant(user("t1"), T1_ROLE)]),
      ...groupsOf(["t1"]),
      hdp: { ...facts().hdp, users: failed("x") },
    });
    expect(protectionKpis(result)).toEqual({
      t0WithoutRoleAssignment: { count: 1, unknown: 0, complete: true },
      t0WithoutHardDeletion: { count: 1, unknown: 0, complete: true },
      unprotectedAccounts: { count: 1, unknown: 0, complete: true },
    });
    expect(protectionKpis(build({ azure: undefined })).t0WithoutHardDeletion.complete).toBe(false);
  });
});
