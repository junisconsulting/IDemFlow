/**
 * Tests for the PIM tier verifier (src/lib/baselines/pimAggregateVerifier.ts),
 * through a stubbed graphFetch that refuses any read it does not expect.
 *
 * What matters: a tenant without any authentication context on activation
 * pays no CA request; a failed CA read makes the check an `error` (unknown,
 * carried forward by the drift report) — never drift, which would mail as a
 * new finding.
 */

import { describe, it, expect } from "vitest";
import { verifyPimTierCompliance } from "@/lib/baselines/pimAggregateVerifier";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

/** Global Reader, a T1 role in the tier data. */
const GLOBAL_READER = "f2ef992c-3afb-46b9-b7cf-a126ee74c451";

/** The shipped T1 resource of the PIM category. */
const T1 = CATEGORY_BY_ID["pim-tier-compliance"].postures[0].resources.find(
  (r) => r.aggregateCheck?.type === "pim-tier" && r.aggregateCheck.tier === "t1",
)!;

/** One T1 role policy whose activation requires MFA, or the given context. */
function policy(context: string | null) {
  return {
    id: `Directory_tenant_${GLOBAL_READER}`,
    scopeId: "/",
    scopeType: "Directory",
    rules: [
      {
        "@odata.type": "#microsoft.graph.unifiedRoleManagementPolicyEnablementRule",
        id: "Enablement_EndUser_Assignment",
        enabledRules: context ? ["Justification"] : ["MultiFactorAuthentication", "Justification"],
      },
      {
        "@odata.type": "#microsoft.graph.unifiedRoleManagementPolicyAuthenticationContextRule",
        id: "AuthenticationContext_EndUser_Assignment",
        isEnabled: context !== null,
        claimValue: context,
      },
    ],
  };
}

/** Answers the PIM read; the CA read is up to the test. Records every endpoint, refuses any other. */
function stubFetch(context: string | null, caRead: () => Response, calls: string[]): GraphFetch {
  return async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.startsWith("/policies/roleManagementPolicies")) {
      return new Response(JSON.stringify({ value: [policy(context)] }), { status: 200 });
    }
    if (endpoint.startsWith("/identity/conditionalAccess/policies")) return caRead();
    throw new Error(`unexpected read ${endpoint}`);
  };
}

describe("verifyPimTierCompliance — Conditional Access read", () => {
  it("reads no CA policies when no role carries an authentication context", async () => {
    const calls: string[] = [];
    const result = await verifyPimTierCompliance(
      stubFetch(null, () => { throw new Error("must not be read"); }, calls),
      T1,
    );
    expect(calls.some((c) => c.includes("conditionalAccess"))).toBe(false);
    expect(result.status).not.toBe("error");
    expect(result.driftedProperties.map((d) => d.propertyName)).not.toContain("t1.mfa-on-activation");
  });

  it("passes the MFA check for a context an enabled CA policy enforces", async () => {
    const enforcing = { id: "ca", state: "enabled", conditions: { applications: { includeAuthenticationContextClassReferences: ["c1"] } } };
    const result = await verifyPimTierCompliance(
      stubFetch("c1", () => new Response(JSON.stringify({ value: [enforcing] }), { status: 200 }), []),
      T1,
    );
    expect(result.status).not.toBe("error");
    expect(result.driftedProperties.map((d) => d.propertyName)).not.toContain("t1.mfa-on-activation");
  });

  it("turns a failed CA read into an error, not drift", async () => {
    const result = await verifyPimTierCompliance(
      stubFetch("c1", () => { throw new GraphApiError(503, { error: { code: "ServiceUnavailable", message: "Try again later." } }); }, []),
      T1,
    );
    expect(result.status).toBe("error");
    expect(result.driftedProperties).toEqual([]);
  });
});

describe("verifyPimTierCompliance — tier data", () => {
  it("reports the tier's policies only when the tier data puts its role there", async () => {
    const t0 = CATEGORY_BY_ID["pim-tier-compliance"].postures[0].resources.find(
      (r) => r.aggregateCheck?.type === "pim-tier" && r.aggregateCheck.tier === "t0",
    )!;
    const result = await verifyPimTierCompliance(stubFetch(null, () => { throw new Error("must not be read"); }, []), t0);
    expect(result.status).toBe("missing");
    expect(result.actual).toEqual([]);
  });
});
