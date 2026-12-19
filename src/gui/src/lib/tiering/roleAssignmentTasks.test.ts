import { describe, expect, it } from "vitest";
import {
  GLOBAL_ADMIN_ROLE_ID,
  defaultOrder,
  findingBadge,
  roleAssignmentTasks,
  rowSeverity,
  type RoleTaskReads,
} from "@/lib/tiering/roleAssignmentTasks";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

const HELPDESK = "729827e3-9c14-49f7-bb1b-9608f156bbb8"; // T1
const OK = { ok: true } as const;
const ALL_READ: RoleTaskReads = { schedules: OK, eligibilities: OK, breakGlass: OK, verdicts: OK, directoryObjects: OK, auNames: OK };
const UNKNOWN_STATE = { kind: "unknown", reason: "PIM schedules could not be read" } as const;

let next = 0;
/** A permanent tenant-wide Global Administrator user, not break-glass, unless overridden. */
function row(over: Partial<EnrichedRoleAssignment> = {}): EnrichedRoleAssignment {
  next += 1;
  return {
    id: `row${next}`,
    roleDefinitionId: GLOBAL_ADMIN_ROLE_ID,
    isBuiltInRole: true,
    principalId: `p${next}`,
    principalDisplayName: `Principal ${next}`,
    principalType: "user",
    directoryScopeId: "/",
    tier: "t0",
    isManagedGroup: false,
    state: { kind: "permanent" },
    isBreakGlass: false,
    ...over,
  };
}

const tasksOf = (assignments: EnrichedRoleAssignment[], reads: Partial<RoleTaskReads> = {}, declaredBreakGlass = 2) =>
  roleAssignmentTasks({ assignments, reads: { ...ALL_READ, ...reads }, declaredBreakGlass });
const task = (list: ReturnType<typeof tasksOf>, id: string) => list.tasks.find((t) => t.id === id);

describe("roleAssignmentTasks (spec role-assignments-tasks)", () => {
  it("splits a user's permanent T0 (critical) from T1 (warning), and leaves the rest to the green line", () => {
    const t0 = row();
    const t1 = row({ roleDefinitionId: HELPDESK, tier: "t1" });
    const list = tasksOf([
      t0,
      t1,
      row({ tier: "t2" }),
      row({ state: { kind: "eligible" } }),
      row({ state: { kind: "activated" } }),
      row({ state: { kind: "until", endDateTime: "2027-01-12T10:00:00Z" } }),
      row({ isBreakGlass: true }),
    ]);
    expect(task(list, "standingT0")).toMatchObject({ severity: "critical", principals: 1, assignments: 1, rowIds: new Set([t0.id]) });
    expect(task(list, "standingT1")).toMatchObject({ severity: "warning", principals: 1 });
    expect(list.inOrder).toBe(5);
    expect(list.tasks.map((t) => t.id)).toEqual(["standingT0", "standingT1", "globalAdmins"]);
  });

  it("counts accounts and grants: one account, two roles, its activated eligibility once", () => {
    const list = tasksOf([
      row({ principalId: "u1" }),
      row({ principalId: "u1", roleDefinitionId: "e8611ab8-c189-46e8-94e1-60213ab1f814" }), // Privileged Role Administrator, T0
    ]);
    expect(task(list, "standingT0")).toMatchObject({ principals: 1, assignments: 2 });
    const ga = tasksOf([row({ principalId: "u2", state: { kind: "eligible" } }), row({ principalId: "u2", state: { kind: "activated" } })]);
    expect(task(ga, "globalAdmins")).toBeUndefined();
  });

  it("opens task 5 for possibly permanent rows alone, and never calls them a finding (decision 17)", () => {
    const possible = row({ state: UNKNOWN_STATE });
    const list = tasksOf([possible], { schedules: { ok: false, reason: "403" } });
    expect(task(list, "standingT0")).toMatchObject({ principals: 0, possible: { principals: 1, assignments: 1 }, rowIds: new Set([possible.id]) });
    expect(rowSeverity(possible)).toBe("critical");
    expect(findingBadge(possible)).toBeNull();
    expect(task(list, "notJudged")?.rowIds).toEqual(new Set([possible.id]));
    expect(list.inOrder).toBeNull();
  });

  it("does not count an account twice when it holds one role permanently and another possibly", () => {
    const known = row({ principalId: "u1" });
    const possible = row({ principalId: "u1", roleDefinitionId: "e8611ab8-c189-46e8-94e1-60213ab1f814", state: UNKNOWN_STATE });
    const t = task(tasksOf([known, possible]), "standingT0");
    expect(t).toMatchObject({ principals: 1, rowIds: new Set([known.id, possible.id]) });
    expect(t?.possible).toBeUndefined();
  });

  it("counts break-glass accounts while their list is unreadable, without '≥', and says so (decision 18)", () => {
    const list = tasksOf([row({ isBreakGlass: undefined })], { breakGlass: { ok: false, reason: "refused" } }, 0);
    expect(task(list, "standingT0")).toMatchObject({ principals: 1, mayIncludeBreakGlass: true });
    expect(task(list, "standingT0")?.possible).toBeUndefined();
    expect(task(list, "breakGlass")).toBeUndefined();
    expect(task(list, "notJudged")?.failedReads).toEqual([{ label: "Declared break-glass accounts", reason: "refused" }]);
  });

  it("asks to declare break-glass accounts only when the store answered with none (decision 9)", () => {
    expect(task(tasksOf([], {}, 0), "breakGlass")).toMatchObject({ severity: "hint", rowIds: null });
    expect(task(tasksOf([], {}, 2), "breakGlass")).toBeUndefined();
  });

  it("flags apps holding T0/T1 roles in any state, except Microsoft's, and counts unknown owners (decisions 7, 19)", () => {
    const sp = (appKind: EnrichedRoleAssignment["appKind"], over: Partial<EnrichedRoleAssignment> = {}) =>
      row({ principalType: "servicePrincipal", appKind, roleDefinitionId: HELPDESK, tier: "t1", ...over });
    const microsoft = sp("microsoft");
    const list = tasksOf([sp("thirdParty"), sp("ownerUnknown"), sp("managedIdentity", { state: { kind: "until", endDateTime: "2027-01-01" } }), microsoft, sp("myOrg", { tier: "t2" })]);
    expect(task(list, "apps")).toMatchObject({ severity: "warning", principals: 3, ownerUnknown: 1 });
    expect(findingBadge(microsoft)).toBeNull();
    expect(list.inOrder).toBe(2);
  });

  it("flags groups holding T0/T1 roles permanently, not eligibly (decision 12)", () => {
    const list = tasksOf([
      row({ principalType: "group", roleDefinitionId: HELPDESK, tier: "t1" }),
      row({ principalType: "group", roleDefinitionId: HELPDESK, tier: "t1", state: { kind: "eligible" } }),
    ]);
    expect(task(list, "groups")).toMatchObject({ severity: "warning", principals: 1 });
  });

  describe("Global Administrators (decision 8)", () => {
    const users = (n: number, over: Partial<EnrichedRoleAssignment> = {}) =>
      Array.from({ length: n }, () => row({ state: { kind: "eligible" }, ...over }));

    it("warns at 5 people, eligible and active, break-glass included; not at 4", () => {
      expect(task(tasksOf(users(4)), "globalAdmins")).toBeUndefined();
      const five = tasksOf([...users(3), row({ isBreakGlass: true }), row({ isBreakGlass: true })]);
      expect(task(five, "globalAdmins")).toMatchObject({ severity: "warning", principals: 5, lowerBound: false });
    });

    it("makes the count a lower bound for a group, shown as a hint below 5; an app is named only", () => {
      const group = row({ principalType: "group", principalDisplayName: "grp-admins", state: { kind: "eligible" } });
      const app = row({ principalType: "servicePrincipal", appKind: "thirdParty", principalDisplayName: "Sync app" });
      const list = tasksOf([...users(2), group, app]);
      expect(task(list, "globalAdmins")).toMatchObject({
        severity: "hint",
        principals: 2,
        lowerBound: true,
        holders: { groups: ["grp-admins"], apps: ["Sync app"] },
      });
      expect(task(list, "globalAdmins")?.rowIds?.size).toBe(4);
      expect(task(tasksOf([...users(2), app]), "globalAdmins")).toBeUndefined();
    });

    it("opens as a hint when eligibilities could not be read, even with no person counted", () => {
      const list = tasksOf([], { eligibilities: { ok: false, reason: "500" } });
      expect(task(list, "globalAdmins")).toMatchObject({ severity: "hint", principals: 0, lowerBound: true });
      expect(task(list, "notJudged")?.failedReads?.[0].label).toBe("Eligible assignments (missing from the table)");
    });
  });

  it("keeps Unclassified out of both the tasks and the green line, and Unknown tiers in task 10 (decision 11)", () => {
    const unknownTier = row({ tier: undefined, isBuiltInRole: false });
    const list = tasksOf([row({ tier: null, isBuiltInRole: false }), unknownTier, row({ tier: "t2" })]);
    expect(list.unclassified).toBe(1);
    expect(list.inOrder).toBe(1);
    expect(task(list, "notJudged")).toMatchObject({ unknownTier: true, rowIds: new Set([unknownTier.id]), failedReads: [] });
  });

  it("counts an activated eligibility once in the green line", () => {
    const list = tasksOf([row({ principalId: "u9", state: { kind: "eligible" } }), row({ principalId: "u9", state: { kind: "activated" } })]);
    expect(list.inOrder).toBe(1);
  });

  it("shows no green line while any read failed (decision 21)", () => {
    expect(tasksOf([row({ tier: "t2" })]).inOrder).toBe(1);
    expect(tasksOf([row({ tier: "t2" })], { auNames: { ok: false, reason: "x" } }).inOrder).toBeNull();
  });

  it("orders critical, then warnings 6, 7, 12, 8, then hints (decision 4)", () => {
    const list = tasksOf(
      [
        row({ principalType: "group", roleDefinitionId: HELPDESK, tier: "t1" }),
        ...Array.from({ length: 5 }, () => row({ state: { kind: "eligible" } })),
        row({ principalType: "servicePrincipal", appKind: "thirdParty", tier: "t1", roleDefinitionId: HELPDESK }),
        row({ roleDefinitionId: HELPDESK, tier: "t1" }),
        row(),
        row({ tier: undefined }),
      ],
      {},
      0,
    );
    expect(list.tasks.map((t) => t.id)).toEqual(["standingT0", "standingT1", "apps", "groups", "globalAdmins", "breakGlass", "notJudged"]);
  });

  it("sorts rows by severity, then tier, then name (decision 22)", () => {
    const rows = [
      row({ tier: "t2", principalDisplayName: "a" }),
      row({ tier: null, principalDisplayName: "b", state: { kind: "eligible" } }),
      row({ roleDefinitionId: HELPDESK, tier: "t1", principalDisplayName: "c" }),
      row({ principalDisplayName: "z" }),
      row({ principalDisplayName: "y" }),
      row({ tier: "t0", state: { kind: "eligible" }, principalDisplayName: "d" }),
    ];
    expect([...rows].sort(defaultOrder).map((r) => r.principalDisplayName)).toEqual(["y", "z", "c", "d", "a", "b"]);
  });
});
