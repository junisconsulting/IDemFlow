/**
 * Tests for the Conditional Access governance verifier
 * (src/lib/baselines/caAggregateVerifier.ts), driven through a stubbed
 * graphFetch so no network is involved.
 *
 * The case that matters most: a failed break-glass account lookup must
 * come back as an `error` result for that one resource. It used to
 * reject past the evaluator's catch, and verifyPosture's Promise.all then
 * dropped the naming and snapshot results of the same category with it.
 */

import { describe, it, expect } from "vitest";
import { verifyCaGovernance } from "@/lib/baselines/caAggregateVerifier";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { BaselineResource } from "@/types/baselines";
import type { CaPolicy } from "@/types/conditionalAccess";

const BREAK_GLASS_ID = "00000000-0000-4000-8000-0000000000bb";
const EXCLUDE_GROUP_ID = "00000000-0000-4000-8000-0000000000cc";

// One enforced policy that excludes the break-glass account through its
// exclusion group — the form the IDemFlow default CA naming schema v1.0
// mandates.
const POLICY: CaPolicy = {
  id: "policy-1",
  displayName: "CA001-GLB-BlockLegacyAuth",
  state: "enabled",
  createdDateTime: "2026-01-01T00:00:00Z",
  modifiedDateTime: "2026-01-02T00:00:00Z",
  conditions: { users: { excludeUsers: [], excludeGroups: [EXCLUDE_GROUP_ID] } },
  grantControls: null,
  sessionControls: null,
};

/** The shipped break-glass resource with one declared account injected. */
function breakGlassResource(): BaselineResource {
  const resource = CATEGORY_BY_ID["conditional-access"].postures[0].resources.find(
    (r) =>
      r.aggregateCheck?.type === "ca-governance" &&
      r.aggregateCheck.check === "break-glass",
  );
  if (!resource) throw new Error("the catalog no longer has a break-glass resource");
  return { ...resource, desired: { breakGlassUserIds: [BREAK_GLASS_ID] } };
}

/** A JSON 200 response — the shape the real graphFetch hands back. */
function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

/**
 * Answer the policy list and the account's group read; each test decides
 * how the account lookup itself behaves (the real graphFetch throws
 * GraphApiError on any non-OK status, so the stub does the same).
 */
function stubFetch(lookupAccount: () => Response): GraphFetch {
  return async (endpoint) => {
    if (endpoint.startsWith("/identity/conditionalAccess/policies")) {
      return ok({ value: [POLICY] });
    }
    if (endpoint.includes("/transitiveMemberOf")) {
      return ok({ value: [{ id: EXCLUDE_GROUP_ID }] });
    }
    if (endpoint.startsWith(`/users/${BREAK_GLASS_ID}`)) return lookupAccount();
    throw new Error(`unexpected Graph call: ${endpoint}`);
  };
}

describe("verifyCaGovernance — break-glass check", () => {
  it("resolves a failed account lookup to an error result instead of rejecting", async () => {
    const graphFetch = stubFetch(() => {
      throw new GraphApiError(500, null);
    });

    const result = await verifyCaGovernance(graphFetch, breakGlassResource());

    expect(result.status).toBe("error");
    expect(result.driftedProperties).toEqual([]);
    expect(result.errorMessage).toBeTruthy();
  });

  it("reports an account that no longer exists as a finding, not an error", async () => {
    const graphFetch = stubFetch(() => {
      throw new GraphApiError(404, null);
    });

    const result = await verifyCaGovernance(graphFetch, breakGlassResource());

    expect(result.status).toBe("drifts");
    expect(result.driftedProperties).toHaveLength(1);
    expect(result.driftedProperties[0].propertyName).toContain(BREAK_GLASS_ID);
  });

  it("matches when the account is excluded through its exclusion group", async () => {
    const graphFetch = stubFetch(() =>
      ok({ id: BREAK_GLASS_ID, displayName: "Break Glass 1", userPrincipalName: "bg1@contoso.test" }),
    );

    const result = await verifyCaGovernance(graphFetch, breakGlassResource());

    expect(result.status).toBe("matches");
  });
});

describe("verifyCaGovernance — unread CA governance store", () => {
  it("reports the hold as the check's error without reading Graph", async () => {
    const graphFetch: GraphFetch = async (endpoint) => {
      throw new Error(`unexpected Graph call: ${endpoint}`);
    };
    const resource = { ...breakGlassResource(), desired: { unreadable: "CA governance unreadable — refused." } };

    const result = await verifyCaGovernance(graphFetch, resource);

    // "error", not "missing": an unread store is not an unconfigured one.
    expect(result.status).toBe("error");
    expect(result.errorMessage).toBe("CA governance unreadable — refused.");
    expect(result.driftedProperties).toEqual([]);
  });
});
