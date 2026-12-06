import { describe, expect, it } from "vitest";
import {
  NO_SCHEDULE,
  SCHEDULES_UNREADABLE,
  activeStateLookup,
  assignmentTierLookup,
  globalAdminSubtitle,
  permanentT0T1Subtitle,
  standingT0T1Warning,
  summarizeRoleAssignments,
} from "@/lib/tiering/roleAssignments";
import type { AssignmentState, EnrichedRoleAssignment } from "@/types/directoryRole";

const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10"; // T0
const HELPDESK = "729827e3-9c14-49f7-bb1b-9608f156bbb8"; // T1
const NOT_IN_DATA = "00000000-0000-0000-0000-00000000abcd";
const CUSTOM = "11111111-1111-1111-1111-111111111111";
const builtIn = (roleDefinitionId: string) => ({ roleDefinitionId, isBuiltInRole: true });
const custom = { roleDefinitionId: CUSTOM, isBuiltInRole: false };

describe("assignmentTierLookup (decision 30)", () => {
  it("tiers a built-in role at once while the custom-role verdicts load", () => {
    const tierOf = assignmentTierLookup(undefined);
    expect(tierOf(builtIn(GLOBAL_ADMIN))).toBe("t0");
    expect(tierOf(builtIn(NOT_IN_DATA))).toBeNull();
    expect(tierOf(custom)).toBeUndefined();
  });

  it("keeps a built-in role's tier, even one missing from the data, when the verdicts cannot be read", () => {
    const tierOf = assignmentTierLookup({ ok: false, reason: "403" });
    expect(tierOf(builtIn(HELPDESK))).toBe("t1");
    expect(tierOf(builtIn(NOT_IN_DATA))).toBeNull();
    expect(tierOf(custom)).toBeUndefined();
  });

  it("takes a custom role's tier from its verdict, Unclassified without one", () => {
    const tierOf = assignmentTierLookup({ ok: true, value: [{ roleId: CUSTOM.toUpperCase(), displayName: "c", tier: "t0", reason: "" }] });
    expect(tierOf(custom)).toBe("t0");
    expect(tierOf({ roleDefinitionId: "22222222-2222-2222-2222-222222222222", isBuiltInRole: false })).toBeNull();
  });

  it("keeps a verdict's Unknown, e.g. when its consent policy cannot be read", () => {
    // Wave 3, 2026-12-04: Role Assignments showed such a role as Unclassified.
    const tierOf = assignmentTierLookup({ ok: true, value: [{ roleId: CUSTOM, displayName: "c", tier: undefined, reason: "" }] });
    expect(tierOf(custom)).toBeUndefined();
  });
});

describe("activeStateLookup (spec role-assignment-state, decisions 4, 6, 7)", () => {
  const grant = { principalId: "U1", roleDefinitionId: GLOBAL_ADMIN, directoryScopeId: "/" };
  const instance = (over: Record<string, unknown>) => ({ ...grant, principalId: "u1", memberType: "Direct", ...over });

  it("reads permanent, time-bound and activated from the grant's own instance, matched case-insensitively", () => {
    const stateOf = (over: Record<string, unknown>) => activeStateLookup({ ok: true, value: [instance(over)] })(grant);
    expect(stateOf({ assignmentType: "Assigned", endDateTime: null })).toEqual({ kind: "permanent" });
    expect(stateOf({ assignmentType: "Assigned", endDateTime: "2027-01-12T10:00:00Z" })).toEqual({
      kind: "until",
      endDateTime: "2027-01-12T10:00:00Z",
    });
    expect(stateOf({ assignmentType: "Activated", endDateTime: "2026-12-06T18:00:00Z" })).toEqual({ kind: "activated" });
  });

  it("takes a member's activation through a group as activated", () => {
    const stateOf = activeStateLookup({ ok: true, value: [instance({ memberType: "Group", assignmentType: "Activated" })] });
    expect(stateOf(grant)).toEqual({ kind: "activated" });
  });

  it("ignores a member's copy of a group's assignment and other scopes, leaving the grant Unknown", () => {
    const stateOf = activeStateLookup({
      ok: true,
      value: [instance({ memberType: "Group", assignmentType: "Assigned" }), instance({ directoryScopeId: "/au1" })],
    });
    expect(stateOf(grant)).toEqual({ kind: "unknown", reason: NO_SCHEDULE });
  });

  it("keeps a permanent instance over another of the same grant", () => {
    const stateOf = activeStateLookup({
      ok: true,
      value: [instance({ assignmentType: "Assigned" }), instance({ assignmentType: "Activated", endDateTime: "2026-12-06T18:00:00Z" })],
    });
    expect(stateOf(grant).kind).toBe("permanent");
  });

  it("makes every active assignment permanent without P2, and Unknown when the read failed otherwise", () => {
    expect(activeStateLookup({ ok: false, reason: "no P2", unlicensed: true })(grant)).toEqual({ kind: "permanent" });
    expect(activeStateLookup({ ok: false, reason: "403" })(grant)).toEqual({ kind: "unknown", reason: SCHEDULES_UNREADABLE });
  });
});

describe("summarizeRoleAssignments, its KPI subtitles and the warning", () => {
  const PERMANENT: AssignmentState = { kind: "permanent" };
  const row = (
    tier: EnrichedRoleAssignment["tier"],
    over: Partial<EnrichedRoleAssignment> = {},
  ): EnrichedRoleAssignment =>
    ({ roleDefinitionId: GLOBAL_ADMIN, principalType: "user", state: PERMANENT, isBreakGlass: false, tier, ...over }) as EnrichedRoleAssignment;
  const noNotes = { pimUnlicensed: false, breakGlassUnknown: false };

  it("warns about a user's permanent T0/T1 role only, and not on a declared break-glass account", () => {
    const summary = summarizeRoleAssignments([
      row("t0"),
      row("t1"),
      row("t2"),
      row("t0", { isBreakGlass: true }),
      row("t0", { principalType: "group" }),
      row("t0", { principalType: "servicePrincipal" }),
      row("t0", { state: { kind: "eligible" } }),
      row("t0", { state: { kind: "activated" } }),
      row("t0", { state: { kind: "until", endDateTime: "2027-01-12T10:00:00Z" } }),
    ]);
    expect(summary.permanentT0T1UserCount).toBe(2);
    expect(summary.groupAssignments).toBe(1);
    expect(summary.spAssignments).toBe(1);
    expect(standingT0T1Warning(summary, noNotes)).toBe(
      "2 T0/T1 role assignments are held permanently by users. Make them PIM-eligible so they are active only when needed.",
    );
  });

  it("counts break-glass accounts while their list is not known, and says so", () => {
    const summary = summarizeRoleAssignments([row("t0", { isBreakGlass: undefined })]);
    expect(summary.permanentT0T1UserCount).toBe(1);
    expect(standingT0T1Warning(summary, { pimUnlicensed: true, breakGlassUnknown: true })).toBe(
      "1 T0/T1 role assignment is held permanently by users. Making them PIM-eligible needs Entra ID P2, which this tenant does not have. Break-glass accounts are counted too, because the declared ones are not known (CA governance, readable with IDemFlow Operator).",
    );
  });

  it("counts an Unknown state or tier as unknown, never as none", () => {
    const unknown: AssignmentState = { kind: "unknown", reason: SCHEDULES_UNREADABLE };
    const onlyUnknown = summarizeRoleAssignments([row("t0", { state: unknown }), row(undefined), row(undefined, { state: { kind: "eligible" } })]);
    expect(onlyUnknown.permanentT0T1UserCount).toBe(0);
    expect(onlyUnknown.possiblyPermanentT0T1UserCount).toBe(1);
    expect(onlyUnknown.unknownTierUserCount).toBe(1);
    expect(permanentT0T1Subtitle(onlyUnknown)).toBe("None known, plus 1 possibly permanent and 1 with unknown tier");
    expect(standingT0T1Warning(onlyUnknown, noNotes)).toBe(
      "1 T0/T1 role assignment of users may be permanent: whether they are could not be determined. Make them PIM-eligible so they are active only when needed.",
    );

    const both = summarizeRoleAssignments([row("t0"), row("t1", { state: unknown })]);
    expect(permanentT0T1Subtitle(both)).toBe("Should be PIM-eligible; plus 1 possibly permanent");
    expect(standingT0T1Warning(both, noNotes)).toMatch(/^At least 1 T0\/T1 role assignment is held permanently by users\. 1 more may be permanent/);
  });

  it("gives the all-clear only when nothing is unknown, and warns about nothing then", () => {
    const clear = summarizeRoleAssignments([row("t2"), row("t0", { state: { kind: "eligible" } })]);
    expect(permanentT0T1Subtitle(clear)).toBe("None held permanently");
    expect(standingT0T1Warning(clear, noNotes)).toBeNull();
  });

  it("counts Global Administrator accounts, not rows: an activated eligibility counts once, as eligible", () => {
    const { globalAdmin } = summarizeRoleAssignments([
      row("t0", { principalId: "perm" }),
      row("t0", { principalId: "bg", isBreakGlass: true }),
      row("t0", { principalId: "elig", state: { kind: "activated" } }),
      row("t0", { principalId: "elig", state: { kind: "eligible" } }),
      row("t0", { principalId: "both", state: { kind: "eligible" } }),
      row("t0", { principalId: "both" }),
      row("t0", { principalId: "until", state: { kind: "until", endDateTime: "2027-01-12T10:00:00Z" } }),
    ]);
    expect(globalAdmin).toEqual({ total: 5, permanent: 3, eligible: 1 });
    expect(globalAdminSubtitle(globalAdmin)).toBe("3 permanent, 1 eligible, 1 other active");
    expect(globalAdminSubtitle({ total: 1, permanent: 1, eligible: 0 })).toBe("1 permanent, 0 eligible");
  });
});
