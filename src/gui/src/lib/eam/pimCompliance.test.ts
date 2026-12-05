import { describe, it, expect } from "vitest";
import { enforcedAuthContexts, evaluatePimTierCompliance, rolesForTier } from "@/lib/eam/pimCompliance";
import { getPimConfigForTier } from "@/config/tieringConfig";
import { entraRoleEntry } from "@/lib/tiering/roleTiering";
import type { PimRolePolicy } from "@/types/pim";
import type { CaPolicy } from "@/types/conditionalAccess";

// Real roles from the tier data: Global Administrator (T0), Global Reader and Helpdesk Administrator (T1).
const GLOBAL_ADMIN = entraRoleEntry("62e90394-69f5-4237-9190-012177145e10")!;
const GLOBAL_READER = entraRoleEntry("f2ef992c-3afb-46b9-b7cf-a126ee74c451")!;
const HELPDESK_ADMIN = entraRoleEntry("729827e3-9c14-49f7-bb1b-9608f156bbb8")!;
const ROLE_A = GLOBAL_READER.id;
const ROLE_B = HELPDESK_ADMIN.id;
const T1_ROLES = [GLOBAL_READER, HELPDESK_ADMIN];
const T1 = getPimConfigForTier("t1")!;

/** A T1 role policy; only the MFA-relevant fields vary. */
function pim(roleDefinitionId: string, overrides: Partial<PimRolePolicy> = {}): PimRolePolicy {
  return { id: roleDefinitionId, roleDefinitionId, scopeId: "/", scopeType: "Directory", ...overrides };
}

/** A CA policy that includes the given authentication contexts. */
function ca(state: CaPolicy["state"], contexts: string[]): CaPolicy {
  return {
    id: "ca",
    displayName: "ca",
    state,
    createdDateTime: "",
    modifiedDateTime: "",
    conditions: { applications: { includeAuthenticationContextClassReferences: contexts } },
    grantControls: null,
    sessionControls: null,
  };
}

/** The MFA check of tier T1 for the given policies and CA state. */
function mfaCheck(policies: PimRolePolicy[], enforced: ReadonlySet<string> | null) {
  const { checks } = evaluatePimTierCompliance("t1", T1_ROLES, policies, T1, enforced);
  return checks.find((c) => c.id === "mfa-on-activation")!;
}

describe("rolesForTier", () => {
  it("takes the roles of a tier from the tier data", () => {
    expect(rolesForTier("t0")).toContainEqual(GLOBAL_ADMIN);
    expect(rolesForTier("t0")).not.toContainEqual(GLOBAL_READER);
    expect(rolesForTier("t1")).toEqual(expect.arrayContaining(T1_ROLES));
  });
});

describe("evaluatePimTierCompliance — which policies belong to the tier", () => {
  it("checks the policies of the tier's roles only, matching the role template id in any case", () => {
    const { tierPolicies } = evaluatePimTierCompliance(
      "t0",
      [GLOBAL_ADMIN],
      [pim(GLOBAL_ADMIN.id.toUpperCase()), pim(ROLE_A)],
      getPimConfigForTier("t0")!,
      null,
    );
    expect(tierPolicies.map((p) => p.roleDefinitionId)).toEqual([GLOBAL_ADMIN.id.toUpperCase()]);
  });
});

describe("enforcedAuthContexts", () => {
  it("counts only contexts of enabled CA policies", () => {
    const set = enforcedAuthContexts([
      ca("enabled", ["c1"]),
      ca("enabledForReportingButNotEnforced", ["c2"]),
      ca("disabled", ["c3"]),
      { ...ca("enabled", []), conditions: {} },
    ]);
    expect([...set]).toEqual(["c1"]);
  });
});

describe("evaluatePimTierCompliance — MFA on activation", () => {
  it("passes plain MFA without a CA read", () => {
    const check = mfaCheck(
      [pim(ROLE_A, { activationRequireMfa: true }), pim(ROLE_B, { activationRequireMfa: true })],
      null,
    );
    expect(check).toMatchObject({ pass: true, actual: "Required" });
  });

  it("passes a context an enabled CA policy enforces", () => {
    const check = mfaCheck(
      [pim(ROLE_A, { activationAuthenticationContext: "c1" }), pim(ROLE_B, { activationAuthenticationContext: "c1" })],
      enforcedAuthContexts([ca("enabled", ["c1"])]),
    );
    expect(check.pass).toBe(true);
  });

  it.each([
    ["report-only", [ca("enabledForReportingButNotEnforced", ["c1"])]],
    ["disabled", [ca("disabled", ["c1"])]],
    ["no", []],
  ])("fails a context with only a %s CA policy, naming it", (_label, caPolicies) => {
    const check = mfaCheck(
      [pim(ROLE_A, { activationAuthenticationContext: "c1" }), pim(ROLE_B, { activationRequireMfa: true })],
      enforcedAuthContexts(caPolicies),
    );
    expect(check).toMatchObject({
      pass: false,
      actual: "authentication context c1 has no enabled Conditional Access policy",
    });
  });

  it("fails a context when the CA policies were not read", () => {
    const check = mfaCheck(
      [pim(ROLE_A, { activationAuthenticationContext: "c1" }), pim(ROLE_B, { activationRequireMfa: true })],
      null,
    );
    expect(check).toMatchObject({ pass: false, actual: "Conditional Access policies could not be read" });
  });

  it("fails a role with MFA and an unenforced context, as PIM's precedence is undocumented", () => {
    const check = mfaCheck(
      [pim(ROLE_B, { activationRequireMfa: true, activationAuthenticationContext: "c2" })],
      new Set(["c1"]),
    );
    expect(check).toMatchObject({ pass: false, actual: "authentication context c2 has no enabled Conditional Access policy" });
  });

  it("passes a mixed tier of MFA and an enforced context", () => {
    const check = mfaCheck(
      [pim(ROLE_A, { activationRequireMfa: true }), pim(ROLE_B, { activationAuthenticationContext: "c2" })],
      new Set(["c2"]),
    );
    expect(check.pass).toBe(true);
  });

  it("fails a mixed tier with a role that has neither, alongside an unenforced context", () => {
    const check = mfaCheck(
      [pim(ROLE_A, { activationAuthenticationContext: null }), pim(ROLE_B, { activationAuthenticationContext: "c2" })],
      new Set(["c1"]),
    );
    expect(check).toMatchObject({
      pass: false,
      actual: "Not all roles require MFA; authentication context c2 has no enabled Conditional Access policy",
    });
  });
});
