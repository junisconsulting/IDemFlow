import { describe, expect, it } from "vitest";
import {
  NO_SCHEDULE,
  SCHEDULES_UNREADABLE,
  ASSIGNED_TO_LABEL,
  activeStateLookup,
  assignedTo,
  assignmentTierLookup,
  principalTypeOf,
  scopeText,
} from "@/lib/tiering/roleAssignments";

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

describe("principalTypeOf, assignedTo and scopeText (spec role-assignments-tasks, decisions 24, 25, 28)", () => {
  it("maps agent identities to service principal and an agent user to user", () => {
    expect(principalTypeOf("#microsoft.graph.group")).toBe("group");
    expect(principalTypeOf("#microsoft.graph.servicePrincipal")).toBe("servicePrincipal");
    expect(principalTypeOf("#microsoft.graph.agentIdentity")).toBe("servicePrincipal");
    expect(principalTypeOf("#microsoft.graph.agentIdentityBlueprintPrincipal")).toBe("servicePrincipal");
    expect(principalTypeOf("#microsoft.graph.agentUser")).toBe("user");
    expect(principalTypeOf("#microsoft.graph.user")).toBe("user");
    // Not expanded: counted as a user, never hidden.
    expect(principalTypeOf(undefined)).toBe("user");
  });

  it("names an app by its kind, and only 'App' while that is not read", () => {
    expect(ASSIGNED_TO_LABEL[assignedTo({ principalType: "servicePrincipal", appKind: "microsoft" })]).toBe("App · Microsoft");
    expect(ASSIGNED_TO_LABEL[assignedTo({ principalType: "servicePrincipal", appKind: "ownerUnknown" })]).toBe("App · owner unknown");
    expect(ASSIGNED_TO_LABEL[assignedTo({ principalType: "servicePrincipal" })]).toBe("App");
    expect(assignedTo({ principalType: "group", appKind: "microsoft" })).toBe("group");
  });

  it("shows names for scopes, the id only beside an unreadable one", () => {
    expect(scopeText({ directoryScopeId: "/" })).toEqual({ label: "Tenant-wide" });
    expect(scopeText({ directoryScopeId: "/administrativeUnits/au1", scopeName: "Berlin" })).toEqual({
      label: "Administrative unit: Berlin",
      id: "au1",
    });
    expect(scopeText({ directoryScopeId: "/administrativeUnits/au1", scopeName: null }).label).toBe(
      "Administrative unit: name not readable",
    );
    expect(scopeText({ directoryScopeId: "/obj1", scopeName: "Payroll app" })).toEqual({ label: "Payroll app", id: "obj1" });
    expect(scopeText({ directoryScopeId: "/obj1", scopeName: null })).toEqual({ label: "One object, name not readable", id: "obj1" });
  });
});
