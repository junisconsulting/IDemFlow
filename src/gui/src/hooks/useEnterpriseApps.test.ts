import { describe, it, expect, vi } from "vitest";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { fetchEnterpriseApps, toAppOwners } from "@/hooks/useEnterpriseApps";

const TENANT = "11111111-1111-1111-1111-111111111111";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const sp = (id: string) => ({
  id,
  appId: `app-${id}`,
  displayName: id,
  servicePrincipalType: "Application",
  createdDateTime: null,
  accountEnabled: true,
  appRoleAssignmentRequired: false,
  appOwnerOrganizationId: "22222222-2222-2222-2222-222222222222",
  publisherName: null,
  signInAudience: null,
  tags: [],
  notes: null,
  homepage: null,
});

/**
 * A tenant whose advanced third-party read lists "live" (with a client secret
 * on its service principal) and "gone"; the
 * per-app reads of "gone" answer `goneStatus` (404 = deleted after the
 * advanced index listed it).
 */
function tenant(goneStatus: number): GraphFetchFn {
  return vi.fn(async (url: string, options?: { body?: string }) => {
    if (url.includes("not(appOwnerOrganizationId eq")) return json({
        value: [{ ...sp("live"), passwordCredentials: [{ endDateTime: "2030-01-01T00:00:00Z" }] }, sp("gone")],
      });
    if (url === "/$batch") {
      const { requests } = JSON.parse(options!.body!) as { requests: { id: string; url: string }[] };
      return json({
        responses: requests.map(({ id, url: sub }) => {
          if (sub.includes("/gone/")) return { id, status: goneStatus, body: { error: { code: "x", message: "x" } } };
          if (sub.endsWith("/owners?$select=id,displayName,userPrincipalName&$top=999"))
            return {
              id,
              status: 200,
              body: { value: [{ id: "u1", displayName: "Ada", userPrincipalName: "ada@contoso.com" }, { id: "sp1", displayName: "Pipeline" }] },
            };
          if (sub.includes("/appRoleAssignments"))
            return { id, status: 200, body: { value: [{ appRoleId: "role1", resourceId: "graph", resourceDisplayName: "Microsoft Graph" }] } };
          if (sub.includes("appRoles")) return { id, status: 200, body: { appRoles: [{ id: "role1", value: "User.Read.All" }] } };
          return { id, status: 200, body: { displayName: "Microsoft Graph" } };
        }),
      });
    }
    return json({ value: [] }); // grants, applications
  }) as unknown as GraphFetchFn;
}

describe("fetchEnterpriseApps third-party read", () => {
  it("reads owners and application permissions per app, and drops an app deleted since it was listed", async () => {
    const { apps } = await fetchEnterpriseApps(tenant(404), "thirdParty", TENANT);
    expect(apps.map((a) => a.id)).toEqual(["live"]);
    expect(apps[0].appType).toBe("thirdParty");
    // A service-principal owner is kept (decision 12a), with no UPN.
    expect(apps[0].owners).toEqual([
      { id: "u1", displayName: "Ada", userPrincipalName: "ada@contoso.com" },
      { id: "sp1", displayName: "Pipeline", userPrincipalName: "" },
    ]);
    expect(apps[0].permissions).toEqual([
      { name: "User.Read.All", type: "Application", resourceDisplayName: "Microsoft Graph", appRoleId: "role1" },
    ]);
  });

  it("shows the expiry of a secret on the service principal, which has no app registration here", async () => {
    const { apps } = await fetchEnterpriseApps(tenant(404), "thirdParty", TENANT);
    expect(apps[0].earliestCredentialExpiry).toBe("2030-01-01T00:00:00.000Z");
    expect(apps[0].hasExpiredCredentials).toBe(false);
  });

  it("fails the whole read when a per-app read fails for any other reason", async () => {
    await expect(fetchEnterpriseApps(tenant(500), "thirdParty", TENANT)).rejects.toThrow(/third-party/);
  });
});

describe("fetchEnterpriseApps — expanded assignment without resourceId", () => {
  // Agent identities: the $expand sweep returns their assignment with every
  // reference null; only the per-object read names the resource.
  const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
    if (url.includes("$expand=appRoleAssignments")) {
      return json({
        value: [
          { id: "agent", appRoleAssignments: [{ appRoleId: "role1", resourceId: null, resourceDisplayName: null }] },
          { id: "plain", appRoleAssignments: [{ appRoleId: "role1", resourceId: "graph", resourceDisplayName: "Microsoft Graph" }] },
        ],
      });
    }
    if (url.startsWith("/servicePrincipals?$filter=servicePrincipalType eq 'Application'")) {
      return json({ value: [{ ...sp("agent"), owners: [] }, { ...sp("plain"), owners: [] }] });
    }
    if (url === "/$batch") {
      const { requests } = JSON.parse(options!.body!) as { requests: { id: string | null; url: string }[] };
      // Graph answers a batch holding a null id with 400 for the whole batch.
      if (requests.some((r) => !r.id)) return json({ error: { code: "BadRequest", message: "x" } }, 400);
      return json({
        responses: requests.map(({ id, url: sub }) => {
          if (sub.includes("/appRoleAssignments"))
            return { id, status: 200, body: { value: [{ appRoleId: "role1", resourceId: "graph", resourceDisplayName: "Microsoft Graph" }] } };
          if (sub.includes("appRoles")) return { id, status: 200, body: { appRoles: [{ id: "role1", value: "User.Read.All" }] } };
          return { id, status: 200, body: { displayName: "Microsoft Graph" } };
        }),
      });
    }
    return json({ value: [] });
  }) as unknown as GraphFetchFn;

  it("re-reads it per object, so every app's permissions resolve to names", async () => {
    const { apps } = await fetchEnterpriseApps(fetch, "allApplications", TENANT);
    for (const app of apps) {
      expect(app.permissions).toEqual([
        { name: "User.Read.All", type: "Application", resourceDisplayName: "Microsoft Graph", appRoleId: "role1" },
      ]);
    }
  });
});

describe("fetchEnterpriseApps — HideApp on the app registration (spec decision 6)", () => {
  /** The full applications read: one own-tenant app ("mine", registration carries HideApp) and one without a registration here ("other"). */
  const fetch = vi.fn(async (url: string) => {
    if (url.includes("$expand=appRoleAssignments")) {
      return json({ value: [{ id: "mine", appRoleAssignments: [] }, { id: "other", appRoleAssignments: [] }] });
    }
    if (url.startsWith("/servicePrincipals?$filter=servicePrincipalType eq 'Application'")) {
      return json({ value: [{ ...sp("mine"), owners: [] }, { ...sp("other"), owners: [] }] });
    }
    if (url.startsWith("/applications?")) {
      return json({ value: [{ id: "a1", appId: "app-mine", keyCredentials: [], passwordCredentials: [], tags: ["HideApp"] }] });
    }
    return json({ value: [] });
  }) as unknown as GraphFetchFn;

  it("marks an app whose own-tenant registration carries HideApp, and leaves one without a registration unknown", async () => {
    const { apps } = await fetchEnterpriseApps(fetch, "allApplications", TENANT);
    const byId = new Map(apps.map((a) => [a.id, a]));
    expect(byId.get("mine")!.applicationHasHideTag).toBe(true);
    expect(byId.get("other")!.applicationHasHideTag).toBeUndefined();
  });
});

describe("toAppOwners", () => {
  it("labels an owner without a display name instead of showing its object id (UX rule 1)", () => {
    expect(toAppOwners([{ id: "3f1c0000-0000-0000-0000-000000000000" }] as Parameters<typeof toAppOwners>[0])).toEqual([
      { id: "3f1c0000-0000-0000-0000-000000000000", displayName: "Unnamed owner", userPrincipalName: "" },
    ]);
  });
});
