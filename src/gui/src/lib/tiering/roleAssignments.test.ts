import { describe, expect, it } from "vitest";
import { assignmentTierLookup, directUserTierSubtitle, summarizeRoleAssignments } from "@/lib/tiering/roleAssignments";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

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

describe("summarizeRoleAssignments and its KPI subtitle", () => {
  const row = (tier: EnrichedRoleAssignment["tier"], assignmentMethod: EnrichedRoleAssignment["assignmentMethod"] = "direct-user") =>
    ({ roleDefinitionId: GLOBAL_ADMIN, tier, assignmentMethod }) as EnrichedRoleAssignment;

  it("counts an Unknown tier as unknown, never as none", () => {
    const summary = summarizeRoleAssignments([row(undefined), row(null), row(undefined, "via-group")]);
    expect(summary.directUserT0T1Count).toBe(0);
    expect(summary.directUserUnknownTierCount).toBe(1);
    expect(directUserTierSubtitle(summary)).toBe("No known T0/T1 direct user assignments, plus 1 with unknown tier");
  });

  it("adds the unknown ones to the anti-pattern count's line, and gives the all-clear only without them", () => {
    expect(directUserTierSubtitle(summarizeRoleAssignments([row("t0"), row(undefined)]))).toBe(
      "1 on T0/T1 roles (anti-pattern) plus 1 with unknown tier",
    );
    expect(directUserTierSubtitle(summarizeRoleAssignments([row("t2")]))).toBe("No T0/T1 direct user assignments");
  });
});
