import { describe, it, expect } from "vitest";
import { buildPimRolePolicy } from "@/lib/eam/pimPolicyParser";

/** One Graph policy row carrying the given rules. */
function rawPolicy(rules: unknown[]): Record<string, unknown> {
  return {
    id: "Directory_tenant_f2ef992c-3afb-46b9-b7cf-a126ee74c451",
    scopeId: "/",
    scopeType: "Directory",
    rules,
  };
}

/** The authentication-context rule as Graph returns it. */
function contextRule(isEnabled: boolean, claimValue: string | null) {
  return {
    "@odata.type": "#microsoft.graph.unifiedRoleManagementPolicyAuthenticationContextRule",
    id: "AuthenticationContext_EndUser_Assignment",
    isEnabled,
    claimValue,
  };
}

describe("buildPimRolePolicy — authentication context on activation", () => {
  it("reads the claim value when the rule is enabled", () => {
    expect(buildPimRolePolicy(rawPolicy([contextRule(true, "c1")])).activationAuthenticationContext).toBe("c1");
  });

  it("is null when the rule is present but disabled", () => {
    expect(buildPimRolePolicy(rawPolicy([contextRule(false, "c1")])).activationAuthenticationContext).toBeNull();
  });

  it("stays undefined when the rule is absent", () => {
    expect(buildPimRolePolicy(rawPolicy([])).activationAuthenticationContext).toBeUndefined();
  });
});

describe("buildPimRolePolicy — activation rules and role (B55)", () => {
  // Verbatim shape of a live policy (DEV tenant, P2, 2026-11-09): the id ends in the
  // role id, and the enablement rule is typed ...EnablementRule, not ...EnabledRule.
  const live = {
    id: "Directory_00000000-0000-4000-8000-0000000000d0_62e90394-69f5-4237-9190-012177145e10",
    scopeId: "/",
    scopeType: "Directory",
    rules: [
      {
        "@odata.type": "#microsoft.graph.unifiedRoleManagementPolicyEnablementRule",
        id: "Enablement_EndUser_Assignment",
        enabledRules: ["MultiFactorAuthentication", "Justification"],
        target: { caller: "EndUser", operations: ["all"], level: "Assignment", inheritableSettings: [], enforcedSettings: [] },
      },
    ],
  };

  it("reads MFA, justification and ticket from the live enablement rule", () => {
    expect(buildPimRolePolicy(live)).toMatchObject({
      activationRequireMfa: true,
      activationRequireJustification: true,
      activationRequireTicket: false,
    });
  });

  it("takes the role from the last segment of the policy id", () => {
    expect(buildPimRolePolicy(live).roleDefinitionId).toBe("62e90394-69f5-4237-9190-012177145e10");
  });
});
