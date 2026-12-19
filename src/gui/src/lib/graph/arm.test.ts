import { describe, it, expect, vi, afterEach } from "vitest";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { executeArmFetch, runResourceGraphQuery, type ArmSession } from "@/lib/graph/arm";
import { parseAzureScope } from "@/lib/graph/armScope";
import type { ActiveTenantSession } from "@/contexts/TenantContext";

describe("runResourceGraphQuery", () => {
  const session = {
    tenant: { displayName: "Test" },
    account: { tenantId: "t" },
    instance: { acquireTokenSilent: async () => ({ accessToken: "token" }) },
  } as unknown as ActiveTenantSession;

  /** Run one query against a stubbed fetch and return the URL and body it sent. */
  async function sent(...args: [string[]?, ("AtScopeAndBelow" | "AtScopeExact")?]) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [{ a: 1 }] })));
    vi.stubGlobal("fetch", fetchMock);
    const rows = await runResourceGraphQuery(session, "q", ...args);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    return { rows, url, body: JSON.parse(init.body) };
  }

  afterEach(() => vi.unstubAllGlobals());

  it("keeps the verified API version and sends no scope filter when none is asked for", async () => {
    const { rows, url, body } = await sent(["root"]);
    expect(rows).toEqual([{ a: 1 }]);
    expect(url).toContain("api-version=2021-03-01");
    expect(body.managementGroups).toEqual(["root"]);
    expect(body.options).not.toHaveProperty("authorizationScopeFilter");
  });

  it("sends authorizationScopeFilter on an API version that takes it (decision 69)", async () => {
    const { url, body } = await sent(["root"], "AtScopeAndBelow");
    expect(url).toContain("api-version=2022-10-01");
    expect(body.options.authorizationScopeFilter).toBe("AtScopeAndBelow");
  });
});

describe("executeArmFetch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never opens a popup for a silent-only session (the start page, decision 10b): MSAL's error reaches the caller", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const acquireTokenPopup = vi.fn();
    const session = {
      tenant: { displayName: "Test" },
      account: { tenantId: "t" },
      instance: {
        acquireTokenSilent: async () => {
          throw new InteractionRequiredAuthError("interaction_required");
        },
        acquireTokenPopup,
      },
      silentOnly: true,
    } as unknown as ArmSession;
    await expect(executeArmFetch(session, "https://management.azure.com/x", {})).rejects.toBeInstanceOf(InteractionRequiredAuthError);
    expect(acquireTokenPopup).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("parseAzureScope", () => {
  it("parses a management-group scope", () => {
    expect(
      parseAzureScope("/providers/Microsoft.Management/managementGroups/contoso-root"),
    ).toEqual({
      level: "managementGroup",
      managementGroupId: "contoso-root",
      name: "contoso-root",
    });
  });

  it("parses a subscription scope", () => {
    const sub = "11111111-1111-1111-1111-111111111111";
    expect(parseAzureScope(`/subscriptions/${sub}`)).toEqual({
      level: "subscription",
      subscriptionId: sub,
      name: sub,
    });
  });

  it("parses a resource-group scope", () => {
    const sub = "11111111-1111-1111-1111-111111111111";
    expect(
      parseAzureScope(`/subscriptions/${sub}/resourceGroups/rg-prod`),
    ).toEqual({
      level: "resourceGroup",
      subscriptionId: sub,
      name: "rg-prod",
    });
  });

  it("parses a resource scope and takes the resource name as the label", () => {
    const sub = "11111111-1111-1111-1111-111111111111";
    const scope = `/subscriptions/${sub}/resourceGroups/rg-prod/providers/Microsoft.Storage/storageAccounts/stprod01`;
    expect(parseAzureScope(scope)).toEqual({
      level: "resource",
      subscriptionId: sub,
      name: "stprod01",
    });
  });

  it("matches case-insensitively (resourcegroups lower-cased)", () => {
    const sub = "11111111-1111-1111-1111-111111111111";
    expect(
      parseAzureScope(`/subscriptions/${sub}/resourcegroups/rg-prod`).level,
    ).toBe("resourceGroup");
  });

  it("falls back to 'other' for unrecognised scopes", () => {
    expect(parseAzureScope("/some/unknown/thing")).toEqual({
      level: "other",
      name: "/some/unknown/thing",
    });
  });
});
