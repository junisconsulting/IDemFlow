/**
 * Integration: the Access Analyzer's SERVICE-PRINCIPAL query shapes against the
 * real DEV tenant.
 *
 * Companion to user-access.int.test.ts, which covers the user-side shapes. The
 * unit tests already prove the pure projections; what only live Graph can settle
 * is whether the exact requests the resolvers build are ACCEPTED — and, for
 * several of them, whether a documented LIMITATION still holds. Those are
 * tripwires: they assert that something is *rejected* or *empty*, so if Microsoft
 * ever lifts the limitation the test goes red and the workaround can be deleted.
 *
 * Read-only throughout: nothing is created, patched or deleted. Assertions are
 * about request SHAPE and payload SHAPE, never about a particular grant
 * existing — a DEV tenant may legitimately have none of any given thing.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;
let meId: string;
/** Any application-backed SP in the tenant — first-party ones always exist. */
let sp: { id: string; appId: string; displayName?: string } | undefined;
/** A managed identity, if the tenant has one (most DEV tenants do not). */
let managedIdentity: { id: string; alternativeNames?: string[] } | undefined;

/** Did this request get rejected? Returns the status, or 0 if it succeeded. */
async function statusOf(url: string): Promise<number> {
  try {
    await graphFetch(url);
    return 0;
  } catch (err) {
    const status = (err as { status?: number }).status;
    return typeof status === "number" ? status : -1;
  }
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  meId = (await (await graphFetch("/me?$select=id")).json()).id;

  const spRes = await graphFetch(
    "/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id,appId,displayName&$top=1",
  );
  sp = ((await spRes.json()).value ?? [])[0];

  // servicePrincipalType eq is Default-tier filterable, so this must work with
  // NO ConsistencyLevel header — that claim is asserted below.
  const miRes = await graphFetch(
    "/servicePrincipals?$filter=servicePrincipalType eq 'ManagedIdentity'&$select=id,appId,alternativeNames&$top=1",
  );
  managedIdentity = ((await miRes.json()).value ?? [])[0];
});

describe("Access Analyzer — application permissions", () => {
  it("appRoleAssignments is readable through the per-principal navigation", async () => {
    const res = await graphFetch(
      `/servicePrincipals/${sp!.id}/appRoleAssignments?$select=id,appRoleId,resourceId,resourceDisplayName&$top=999`,
    );
    const rows = (await res.json()).value ?? [];
    expect(Array.isArray(rows)).toBe(true);
    for (const r of rows) {
      // Both are GUIDs and both are needed: appRoleId is only unique WITHIN
      // its resource, so the pair is the lookup key.
      expect(r.appRoleId).toBeTruthy();
      expect(r.resourceId).toBeTruthy();
    }
  });

  it("TRIPWIRE: appRoleAssignments still cannot be filtered by principalId", async () => {
    // Microsoft documents $filter on id / principalDisplayName / resourceId
    // ONLY. If this ever starts succeeding, the per-principal navigation in
    // resolveAppPermissions can be replaced by a filtered collection read.
    const status = await statusOf(
      `/servicePrincipals/${sp!.id}/appRoleAssignments?$filter=principalId eq '${sp!.id}'`,
    );
    expect(status).not.toBe(0);
  });

  it("TRIPWIRE: there is still no tenant-wide /appRoleAssignments collection", async () => {
    const status = await statusOf("/appRoleAssignments?$top=1");
    expect(status).not.toBe(0);
  });

  it("resolves an appRoleId to a permission value via the resource's appRoles", async () => {
    // The resource SP is where appRole ids get their names — the mechanism
    // buildAppRoleLookup relies on.
    const res = await graphFetch(
      `/servicePrincipals/${sp!.id}?$select=id,appId,appRoles`,
    );
    const body = await res.json();
    expect(Array.isArray(body.appRoles)).toBe(true);
    for (const role of body.appRoles ?? []) {
      expect(role.id).toBeTruthy();
      // `value` is the string that lands in the roles claim, e.g. "Mail.Read".
      expect(typeof role.value === "string" || role.value === null).toBe(true);
    }
  });
});

describe("Access Analyzer — delegated permission grants", () => {
  it("oauth2PermissionGrants accepts a clientId filter and returns the OBJECT id", async () => {
    const res = await graphFetch(
      `/oauth2PermissionGrants?$filter=clientId eq '${sp!.id}'&$top=999`,
    );
    const rows = (await res.json()).value ?? [];
    expect(Array.isArray(rows)).toBe(true);
    for (const g of rows) {
      // The resolver passes the SP object id, not the appId. If Graph echoed
      // an appId back, the filter would silently match nothing in production.
      expect(g.clientId).toBe(sp!.id);
      // `scope` is ONE space-separated string, not an array. Splitting it
      // wrong is the classic bug on this endpoint.
      expect(g.scope === null || typeof g.scope === "string").toBe(true);
      expect(Array.isArray(g.scope)).toBe(false);
      expect(["AllPrincipals", "Principal"]).toContain(g.consentType);
    }
  });
});

describe("Access Analyzer — service principal navigations", () => {
  it("transitiveMemberOf accepts the group cast with $count under eventual consistency", async () => {
    const res = await graphFetch(
      `/servicePrincipals/${sp!.id}/transitiveMemberOf/microsoft.graph.group?$select=id,displayName,isAssignableToRole,groupTypes&$count=true`,
      { headers: { ConsistencyLevel: "eventual" } },
    );
    expect(Array.isArray((await res.json()).value)).toBe(true);
  });

  it("memberOf accepts the same cast (the direct-membership section)", async () => {
    const res = await graphFetch(
      `/servicePrincipals/${sp!.id}/memberOf/microsoft.graph.group?$select=id,displayName,groupTypes,securityEnabled,isAssignableToRole,onPremisesSyncEnabled&$count=true`,
      { headers: { ConsistencyLevel: "eventual" } },
    );
    expect(Array.isArray((await res.json()).value)).toBe(true);
  });

  it("ownedObjects accepts the application and group casts", async () => {
    for (const cast of ["microsoft.graph.application", "microsoft.graph.group"]) {
      const res = await graphFetch(
        `/servicePrincipals/${sp!.id}/ownedObjects/${cast}?$select=id,displayName&$top=999`,
      );
      expect(Array.isArray((await res.json()).value)).toBe(true);
    }
  });

  it("$expand=federatedIdentityCredentials is accepted on a service principal", async () => {
    const res = await graphFetch(
      `/servicePrincipals/${sp!.id}?$select=id,appId,keyCredentials,passwordCredentials&$expand=federatedIdentityCredentials`,
    );
    const body = await res.json();
    expect(body.id).toBe(sp!.id);
    // Absent when there are none; never a non-array.
    if (body.federatedIdentityCredentials !== undefined) {
      expect(Array.isArray(body.federatedIdentityCredentials)).toBe(true);
    }
  });

  it("the (appId='…') alternate key is accepted on /applications", async () => {
    // Unusual enough a form to be worth pinning — the credentials resolver
    // reaches the application object this way rather than by object id.
    const status = await statusOf(
      `/applications(appId='${sp!.appId}')?$select=id&$expand=federatedIdentityCredentials`,
    );
    // 404 is a legitimate answer for a first-party app whose application object
    // lives in Microsoft's tenant — that is exactly the case the resolver
    // treats as `applicationUnreadable`. What must NOT happen is a 400.
    expect([0, 403, 404]).toContain(status);
  });
});

describe("Access Analyzer — PIM eligibility for service principals", () => {
  it("TRIPWIRE: an ordinary service principal has no eligible role assignments", async (ctx) => {
    // PIM is a premium feature: without P1/P2 the endpoint answers
    // AadPremiumLicenseRequired, which says nothing about the tripwire.
    if (!(await tenantHasEntraPremium(graphFetch))) {
      warnPremiumSkip("service-principal PIM eligibility tripwire");
      ctx.skip();
      return;
    }
    // canHoldEligibleRoles() skips this read for ordinary SPs because Microsoft
    // documents that they cannot perform the activation steps. If this ever
    // returns rows, that gate is wrong and hides real standing privilege.
    const res = await graphFetch(
      `/roleManagement/directory/roleEligibilityScheduleInstances?$filter=principalId eq '${sp!.id}'`,
    );
    expect((await res.json()).value ?? []).toEqual([]);
  });

  it("roleAssignmentScheduleInstances is readable for a service principal", async (ctx) => {
    if (!(await tenantHasEntraPremium(graphFetch))) {
      warnPremiumSkip("service-principal PIM assignment-schedule read");
      ctx.skip();
      return;
    }
    // Still queried for SPs: it is the only place endDateTime appears, so a
    // time-bound active assignment would otherwise look permanent.
    const res = await graphFetch(
      `/roleManagement/directory/roleAssignmentScheduleInstances?$filter=principalId eq '${sp!.id}'&$expand=roleDefinition`,
    );
    expect(Array.isArray((await res.json()).value)).toBe(true);
  });
});

describe("Access Analyzer — managed identity detection", () => {
  it("servicePrincipalType eq 'ManagedIdentity' works WITHOUT ConsistencyLevel", () => {
    // Default-tier filterable per Microsoft's advanced-query property matrix.
    // beforeAll made the call with no header; reaching here proves it.
    expect(managedIdentity === undefined || typeof managedIdentity.id === "string").toBe(
      true,
    );
  });

  it("alternativeNames carries at most one isExplicit= entry and an ARM id", () => {
    if (!managedIdentity) {
      // Most DEV tenants hold no managed identity; the parser's unit tests
      // cover the shapes, this only confirms them against reality when present.
      return;
    }
    const names = managedIdentity.alternativeNames ?? [];
    expect(Array.isArray(names)).toBe(true);
    expect(names.filter((n) => n.startsWith("isExplicit=")).length).toBeLessThanOrEqual(1);
    // The ARM id is NOT always under /subscriptions/. A managed identity
    // created by a policy assignment at management-group scope carries
    // "/providers/Microsoft.Management/managementGroups/…" instead —
    // verified live 2026-09-21, where 3 of 5 identities in the DEV
    // tenant had that form.
    expect(
      names.some(
        (n) => n.startsWith("/subscriptions/") || n.startsWith("/providers/"),
      ),
    ).toBe(true);
  });
});

describe("Access Analyzer — Exchange application RBAC (beta)", () => {
  it("TRIPWIRE: the exchange provider ALLOWS an unfiltered LIST (changed 2026-09)", async () => {
    const status = await statusOf(
      "https://graph.microsoft.com/beta/roleManagement/exchange/roleAssignments",
    );
    // This tripwire fired and was rewritten rather than relaxed. Microsoft
    // documented (and the provider enforced) a mandatory filter on
    // principalId / roleDefinitionId / appScopeId; as of 2026-09-21 the
    // unfiltered call answers 200 with a paged collection — verified live,
    // 100 rows plus an @odata.nextLink.
    //
    // Nothing in the resolver depends on the rejection: it filters by
    // principal because that is the question it asks, and a tenant sweep
    // would be the wrong read regardless. Pinned in the new direction so
    // a revert is noticed too.
    expect(status).toBe(0);
  });

  it("answers the path-prefixed filter, or says the principal is unknown to it", async () => {
    // Three legitimate outcomes, and the resolver behaves differently for each:
    //   0   — the principal has an Exchange service principal; rows (or none).
    //   403 — the RoleManagement.Read.Exchange consent is missing.
    //   400 — Exchange has never seen this principal, because nobody ran
    //         New-ServicePrincipal for it. That is the COMMON case, and the
    //         resolver renders it as an empty section rather than an error.
    // Anything else means the request shape itself is wrong.
    try {
      await graphFetch(
        `https://graph.microsoft.com/beta/roleManagement/exchange/roleAssignments?$filter=principalId eq '/ServicePrincipals/${sp!.id}'`,
      );
    } catch (err) {
      const { status, body } = err as {
        status?: number;
        body?: { error?: { message?: string } };
      };
      expect([400, 403]).toContain(status);
      // Pin the wording isUnknownExchangePrincipal() branches on. If Microsoft
      // rewords it, this goes red before an amber error box appears on nearly
      // every application in the tenant.
      if (status === 400)
        expect(body?.error?.message ?? "").toMatch(/could ?n(?:'|\u2019)?o?t be found/i);
    }
  });

  it("TRIPWIRE: a BARE object id is not how this provider names a principal", async () => {
    // The dangerous failure is not an error — it is a 200 with an empty value,
    // which the analyzer would render as "this application holds nothing in
    // Exchange". If this ever returns rows, exchangePrincipalId() is wrong and
    // every application has been under-reported.
    let rows: unknown[] | null = null;
    try {
      const res = await graphFetch(
        `https://graph.microsoft.com/beta/roleManagement/exchange/roleAssignments?$filter=principalId eq '${sp!.id}'`,
      );
      rows = (await res.json()).value ?? [];
    } catch {
      // Rejected outright is also fine — either way a bare GUID is not usable.
    }
    if (rows) expect(rows).toHaveLength(0);
  });

  it("every returned assignment carries the fields the row builder reads", async () => {
    let rows: Record<string, unknown>[];
    try {
      const res = await graphFetch(
        `https://graph.microsoft.com/beta/roleManagement/exchange/roleAssignments?$filter=principalId eq '/ServicePrincipals/${sp!.id}'`,
      );
      rows = (await res.json()).value ?? [];
    } catch {
      // 403 without the consent — the shape test above already reports that.
      return;
    }
    for (const r of rows) {
      expect(typeof r.id).toBe("string");
      expect(typeof r.roleDefinitionId).toBe("string");
      // Path-prefixed on the way OUT as well as in the filter.
      expect(String(r.principalId)).toMatch(/^\/ServicePrincipals\//i);
      // Exactly one of the two scope fields carries the scope. Both null would
      // leave the row scope-less; the builder treats that as organization-wide,
      // so a shape change here changes what the section claims.
      expect(r.directoryScopeId ?? r.appScopeId).toBeTruthy();
    }
  });

  it("the two name-lookup collections accept an unfiltered LIST", async () => {
    // Unlike roleAssignments, these must be listable — the resolver reads them
    // whole to turn GUIDs into names. A rejection here means every Exchange row
    // would show a raw role GUID (UX rule 1).
    for (const collection of ["roleDefinitions", "customAppScopes"]) {
      const status = await statusOf(
        `https://graph.microsoft.com/beta/roleManagement/exchange/${collection}`,
      );
      expect([0, 403]).toContain(status);
    }
  });
});

describe("Access Analyzer — sign-in activity and deep-link resolution", () => {
  it("the filtered activity report either answers or refuses on the ROLE", async () => {
    // 403 Authentication_RequestFromUnsupportedUserRole is the expected answer
    // when the admin holds no Reports Reader / Security Reader / Global Reader
    // — the branch isRoleRestrictionError() exists for. Anything else (400,
    // 404) would mean the request shape is wrong.
    const status = await statusOf(
      `https://graph.microsoft.com/beta/reports/servicePrincipalSignInActivities?$filter=appId eq '${sp!.appId}'`,
    );
    expect([0, 403]).toContain(status);
  });

  it("/directoryObjects/{id} reports @odata.type for a user and an SP", async () => {
    // The kind-agnostic deep-link resolution depends on this discriminator.
    const user = await (await graphFetch(`/directoryObjects/${meId}`)).json();
    expect(user["@odata.type"]).toBe("#microsoft.graph.user");

    const principal = await (await graphFetch(`/directoryObjects/${sp!.id}`)).json();
    expect(principal["@odata.type"]).toBe("#microsoft.graph.servicePrincipal");
  });
});
