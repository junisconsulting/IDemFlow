import { describe, it, expect } from "vitest";
import {
  coverageFor,
  findBreakGlassGaps,
  inventoryExcludedPrincipals,
  type BreakGlassAccount,
} from "@/lib/eam/caBreakGlass";
import type { CaPolicy } from "@/types/conditionalAccess";

// Five principals with deliberately different exclusion patterns (ids
// synthetic). What these fixtures pin is the PATTERN below (one account
// in every policy, the rest scattered), which is what tells a
// break-glass account apart from an admin account somebody excluded
// once and forgot.
const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";
const U3 = "00000000-0000-4000-8000-000000000003";
const U4 = "00000000-0000-4000-8000-000000000004";
const U5 = "00000000-0000-4000-8000-000000000005";

function policy(
  displayName: string,
  excludeUsers: string[],
  state: CaPolicy["state"] = "enabled",
  excludeGroups: string[] = [],
): CaPolicy {
  return {
    id: `id-${displayName}`,
    displayName,
    state,
    createdDateTime: "2026-01-01T00:00:00Z",
    modifiedDateTime: "2026-01-02T00:00:00Z",
    conditions: { users: { excludeUsers, excludeGroups } },
    grantControls: null,
    sessionControls: null,
  };
}

/**
 * A synthetic exclusion matrix: U1 in all 8, U2 in 3, U3 and U4 in 2
 * each, U5 in 1, and one report-only policy. `excludeGroups` is empty
 * throughout, so the group-form cases are covered separately below.
 */
const SAMPLE_POLICIES: CaPolicy[] = [
  policy("CA001-GLB-BlockLegacyAuth", [U1]),
  policy("CA002-GLB-BlockDeviceCode", [U1, U2], "enabledForReportingButNotEnforced"),
  policy("CA100-ADM-AllApps", [U1, U2, U3]),
  policy("CA101-ADM-AdminPortals", [U1, U2, U3, U4]),
  policy("CA102-ADM-AuthCtxPIM", [U1, U4]),
  policy("CA103-ADM-SecurityInfoReg", [U1, U5]),
  policy("CA400-GST-AllApps", [U1]),
  policy("CA410-GST-AdminPortals", [U1]),
];

function account(id: string, displayName: string, groupIds: string[] = []): BreakGlassAccount {
  return { id, displayName, groupIds };
}

describe("coverageFor — the two valid ways to be excluded", () => {
  it("accepts a direct excludeUsers entry", () => {
    expect(coverageFor(SAMPLE_POLICIES[0], account(U1, "bg-01"))).toBe("direct");
  });

  it("accepts exclusion through a group the account belongs to", () => {
    // The case the whole module exists for: the IDemFlow convention says
    // to exclude via grp-ca-exclude-breakglass, NOT via excludeUsers.
    // Reading only excludeUsers would call this a critical violation.
    const viaGroup = policy("CA900", [], "enabled", ["grp-ca-exclude-breakglass"]);
    const bg = account(U1, "bg-01", ["grp-ca-exclude-breakglass"]);
    expect(coverageFor(viaGroup, bg)).toBe("group");
  });

  it("reports none when the excluded group is not one of the account's", () => {
    const viaOtherGroup = policy("CA900", [], "enabled", ["some-other-group"]);
    const bg = account(U1, "bg-01", ["grp-ca-exclude-breakglass"]);
    expect(coverageFor(viaOtherGroup, bg)).toBe("none");
  });
});

describe("findBreakGlassGaps — against the sample exclusion matrix", () => {
  it("reports nothing for the account every policy excludes", () => {
    const gaps = findBreakGlassGaps(SAMPLE_POLICIES, [account(U1, "bg-01")]);
    expect(gaps).toEqual([]);
  });

  it("names exactly the policies that omit a partially-excluded account", () => {
    // U2 appears in CA002/100/101 only — the other five are gaps.
    const gaps = findBreakGlassGaps(SAMPLE_POLICIES, [account(U2, "adm-02")]);
    expect(gaps.map((g) => g.policyDisplayName)).toEqual([
      "CA001-GLB-BlockLegacyAuth",
      "CA102-ADM-AuthCtxPIM",
      "CA103-ADM-SecurityInfoReg",
      "CA400-GST-AllApps",
      "CA410-GST-AdminPortals",
    ]);
  });

  it("lists every missing account per policy", () => {
    const gaps = findBreakGlassGaps(SAMPLE_POLICIES, [
      account(U1, "bg-01"),
      account(U5, "adm-05"),
    ]);
    // U1 is everywhere, so each gap is about U5 alone.
    expect(gaps).toHaveLength(7);
    expect(gaps.every((g) => g.missing.length === 1)).toBe(true);
    expect(gaps[0].missing[0].displayName).toBe("adm-05");
  });

  it("checks report-only policies — they are one click from enforcing", () => {
    const reportOnly = policy("CA901", [], "enabledForReportingButNotEnforced");
    const gaps = findBreakGlassGaps([reportOnly], [account(U1, "bg-01")]);
    expect(gaps).toHaveLength(1);
  });

  it("skips disabled policies — they cannot lock anybody out", () => {
    const disabled = policy("CA900", [], "disabled");
    expect(findBreakGlassGaps([disabled], [account(U1, "bg-01")])).toEqual([]);
  });

  it("reports nothing when no break-glass account is declared", () => {
    // Silence, not "every policy is broken" — nothing was claimed yet.
    expect(findBreakGlassGaps(SAMPLE_POLICIES, [])).toEqual([]);
  });

  it("accepts a group-excluded account across every policy", () => {
    const viaGroup = SAMPLE_POLICIES.map((p) => ({
      ...p,
      conditions: { users: { excludeUsers: [], excludeGroups: ["grp-bg"] } },
    }));
    const bg = account(U1, "bg-01", ["grp-bg"]);
    expect(findBreakGlassGaps(viaGroup, [bg])).toEqual([]);
  });
});

describe("inventoryExcludedPrincipals — the picker behind the declaration", () => {
  it("leaves out keyword values, which name no account", () => {
    const usage = inventoryExcludedPrincipals([
      policy("CA400-GST", ["GuestsOrExternalUsers", U1]),
    ]);
    expect(usage.map((u) => u.id)).toEqual([U1]);
  });

  it("counts each principal and sorts the most widely excluded first", () => {
    const usage = inventoryExcludedPrincipals(SAMPLE_POLICIES);
    expect(usage[0]).toEqual({ id: U1, directCount: 8, groupCount: 0 });
    const counts = Object.fromEntries(
      usage.map((u) => [u.id, u.directCount + u.groupCount]),
    );
    // The spread that makes the inconsistency visible: one account in
    // all 8, the rest scattered. That is how an admin tells a real
    // break-glass account from one somebody excluded once.
    expect(counts).toEqual({ [U1]: 8, [U2]: 3, [U3]: 2, [U4]: 2, [U5]: 1 });
  });

  it("counts group exclusions separately from direct ones", () => {
    const mixed = [
      policy("CA1", [U1], "enabled", ["grp-bg"]),
      policy("CA2", [], "enabled", ["grp-bg"]),
    ];
    const usage = inventoryExcludedPrincipals(mixed);
    expect(usage).toEqual([
      { id: "grp-bg", directCount: 0, groupCount: 2 },
      { id: U1, directCount: 1, groupCount: 0 },
    ]);
  });

  it("returns nothing for a tenant that excludes nobody", () => {
    expect(inventoryExcludedPrincipals([policy("CA1", [])])).toEqual([]);
  });
});
