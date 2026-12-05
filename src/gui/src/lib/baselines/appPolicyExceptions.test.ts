import { describe, expect, it } from "vitest";
import { defaultPolicyExemptions, readCustomAppPolicies } from "@/lib/baselines/appPolicyExceptions";
import type { GraphFetchFn } from "@/lib/graphHelpers";

const BETA = "https://graph.test/beta";

/** A fake Graph answering by URL; a page may name its nextLink. */
function fake(pages: Record<string, unknown>): GraphFetchFn {
  return async (url) => {
    if (!(url in pages)) return new Response("{}", { status: 404 });
    const body = pages[url];
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200 });
  };
}

describe("readCustomAppPolicies", () => {
  it("reads each policy with every object it applies to, across pages", async () => {
    const list = `${BETA}/policies/appManagementPolicies`;
    const applies = `${BETA}/policies/appManagementPolicies/p1/appliesTo?$select=id,displayName`;
    const policies = await readCustomAppPolicies(
      fake({
        [list]: { value: [{ id: "p1", displayName: "Legacy secrets", isEnabled: true, restrictions: { passwordCredentials: [] } }] },
        [applies]: {
          value: [{ id: "a1", displayName: "Payroll", "@odata.type": "#microsoft.graph.application" }],
          "@odata.nextLink": `${applies}&page=2`,
        },
        [`${applies}&page=2`]: { value: [{ id: "s1", displayName: "Vendor app", "@odata.type": "#microsoft.graph.servicePrincipal" }] },
      }),
      BETA,
    );
    expect(policies).toEqual([
      {
        id: "p1",
        displayName: "Legacy secrets",
        isEnabled: true,
        restrictions: { passwordCredentials: [] },
        appliesTo: [
          { id: "a1", displayName: "Payroll", kind: "application" },
          { id: "s1", displayName: "Vendor app", kind: "service principal" },
        ],
      },
    ]);
  });

  it("fails as a whole when one policy's objects cannot be read", async () => {
    const list = `${BETA}/policies/appManagementPolicies`;
    const read = readCustomAppPolicies(
      fake({ [list]: { value: [{ id: "p1" }] }, [`${BETA}/policies/appManagementPolicies/p1/appliesTo?$select=id,displayName`]: new Error("403") }),
      BETA,
    );
    await expect(read).rejects.toThrow("403");
  });
});

describe("defaultPolicyExemptions", () => {
  it("names every restriction that exempts objects by custom security attribute", () => {
    const actors = { customSecurityAttributes: [{ id: "Apps_Exempt", operator: "equals", value: "yes" }] };
    expect(
      defaultPolicyExemptions({
        applicationRestrictions: {
          passwordCredentials: [{ restrictionType: "passwordAddition", excludeActors: actors }, { restrictionType: "customPasswordAddition", excludeActors: null }],
          audiences: null,
        },
        servicePrincipalRestrictions: { credentials: { credentialAddition: { state: "enabled", excludeActors: actors } } },
      }),
    ).toEqual([
      { restriction: "applicationRestrictions.passwordCredentials[passwordAddition]", excludeActors: actors },
      { restriction: "servicePrincipalRestrictions.credentials.credentialAddition", excludeActors: actors },
    ]);
    expect(defaultPolicyExemptions(undefined)).toEqual([]);
  });
});
