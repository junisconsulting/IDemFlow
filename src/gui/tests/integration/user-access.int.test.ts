/**
 * Integration: the User Access explorer's Entra query shapes against the real
 * DEV tenant.
 *
 * The unit tests already cover the pure parsers; what only live Graph can prove
 * is that the exact request shapes the resolver builds are ACCEPTED — the combos
 * that Graph is fussy about:
 *   - roleAssignments with `$filter=principalId eq …` AND a single
 *     `$expand=roleDefinition` (multi-expand is rejected on this endpoint),
 *   - the `transitiveMemberOf/microsoft.graph.group` OData cast with
 *     `$select` + `$count=true` under `ConsistencyLevel: eventual`,
 *   - the PIM `roleEligibilityScheduleInstances` filter+expand (P2-gated).
 *
 * Read-only: no directory objects are created or deleted. The signed-in admin
 * is used as the principal — the assertions validate the query SHAPE (no 400/
 * 403), not that any particular assignment exists.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { parseDirectoryScope } from "@/lib/access/scope";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

interface RawAssignment {
  directoryScopeId?: string;
  roleDefinition?: { displayName?: string };
}

let graphFetch: GraphFetch;
let meId: string;
let myAssignments: RawAssignment[];

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  meId = (await (await graphFetch("/me?$select=id")).json()).id;

  // Direct directory-role assignments for the signed-in admin — the exact
  // shape the resolver fires per principal. A non-200 here is the failure the
  // suite exists to catch (filter+expand rejected, or a missing read scope).
  const res = await graphFetch(
    `/roleManagement/directory/roleAssignments?$filter=principalId eq '${meId}'&$expand=roleDefinition`,
  );
  myAssignments = (await res.json()).value ?? [];
});

describe("User Access — Entra directory role query shapes (read-only)", () => {
  it("roleAssignments accepts $filter=principalId + single $expand=roleDefinition", () => {
    // Reaching here means beforeAll's request returned 200. Any returned row
    // must carry the expanded roleDefinition and a scope the resolver reads.
    expect(Array.isArray(myAssignments)).toBe(true);
    for (const a of myAssignments) {
      expect(a.directoryScopeId).toBeTruthy();
      expect(a.roleDefinition).toBeDefined();
    }
  });

  it("every real directoryScopeId parses to a known scope level", () => {
    for (const a of myAssignments) {
      const parsed = parseDirectoryScope(a.directoryScopeId ?? "/");
      expect(["tenant", "administrativeUnit", "other"]).toContain(parsed.level);
    }
  });

  it("transitiveMemberOf group cast + $select + $count is accepted (eventual)", async () => {
    const res = await graphFetch(
      `/users/${meId}/transitiveMemberOf/microsoft.graph.group?$select=id,displayName,isAssignableToRole,groupTypes&$count=true`,
      { headers: { ConsistencyLevel: "eventual" } },
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    for (const g of body.value) {
      expect(typeof g.id).toBe("string");
      // The field the resolver keys the Entra-indirect subset on. Real Graph
      // returns it as a NULLABLE boolean — null/absent both mean "not
      // role-assignable", which the resolver's truthy filter handles correctly.
      expect([true, false, null, undefined]).toContain(g.isAssignableToRole);
      // groupTypes rides along on the SAME read for the SharePoint plane —
      // adding it must not cost a second call. Asserted UNCONDITIONALLY: a
      // "only check it when present" form passes vacuously in a tenant where
      // the field never comes back, which is precisely the failure it exists
      // to catch. Graph returns [] for a security group, never null.
      expect(Array.isArray(g.groupTypes)).toBe(true);
    }
  });

  it("PIM eligibility filter+expand works on P2 tenants (skips without premium)", async (ctx) => {
    if (!(await tenantHasEntraPremium(graphFetch))) {
      warnPremiumSkip(
        "User Access PIM eligibility query (roleEligibilityScheduleInstances)",
      );
      ctx.skip();
      return;
    }
    const res = await graphFetch(
      `/roleManagement/directory/roleEligibilityScheduleInstances?$filter=principalId eq '${meId}'&$expand=roleDefinition`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
  });
});

/**
 * SharePoint plane: the group → site hop the whole plane rests on.
 *
 * The plane reports no SharePoint permission it read from SharePoint — it
 * derives site access from Microsoft 365 group membership and ownership,
 * because SharePoint has no per-user reverse index. So the one thing live
 * Graph must confirm is that a Unified group really resolves to a site, and
 * that the resolver's Unified-only filter is not throwing away sites.
 *
 * The site test SKIPS on a tenant with no Microsoft 365 group — which is the
 * DEV tenant's normal state, so it has never actually run there. Before
 * relying on it, seed one M365 group AND add `Sites.Read.All` to
 * INTEGRATION_SCOPES (auth.mjs) with admin consent on the test app
 * registration, otherwise the site read comes back 403.
 */
describe("User Access — SharePoint group-to-site query shapes (read-only)", () => {
  /** Unified groups the SIGNED-IN admin belongs to — the ones whose site they may read. */
  async function myUnifiedGroupIds(): Promise<string[]> {
    const groups = (
      await (
        await graphFetch(
          `/me/transitiveMemberOf/microsoft.graph.group?$select=id,groupTypes&$top=999`,
        )
      ).json()
    ).value as { id: string; groupTypes?: string[] }[];
    return groups.filter((g) => g.groupTypes?.includes("Unified")).map((g) => g.id);
  }

  it("a Microsoft 365 group the ADMIN is in resolves to its site with a webUrl", async (ctx) => {
    // Deliberately a group the signed-in admin belongs to. Delegated
    // Sites.Read.All is intersected with the caller's own access, so picking an
    // arbitrary tenant group would 403 and prove nothing about the shape.
    const mine = await myUnifiedGroupIds();
    if (mine.length === 0) {
      ctx.skip();
      return;
    }

    const site = await (
      await graphFetch(`/groups/${mine[0]}/sites/root?$select=id,displayName,webUrl`)
    ).json();
    expect(typeof site.id).toBe("string");
    // webUrl is what the Scope column links to; without it the row degrades to
    // an unopenable site id.
    expect(typeof site.webUrl).toBe("string");
  });

  it("a private Microsoft 365 group the admin is NOT in answers 403 accessDenied", async (ctx) => {
    // THE PREMISE OF THE PLANE'S FALLBACK. The resolver keeps the row and
    // degrades only its name/link when this exact error appears, and fails the
    // whole plane on any other 403. If Graph ever changed this code, the
    // fallback would silently turn into a plane-wide failure — this is the
    // tripwire. See backlog P8.
    // Neither member nor owner (an owner is site owner), and private: a public group's site
    // answered 200 to an admin who was neither (seen live 2026-12-05).
    const owned = (
      await (await graphFetch(`/me/ownedObjects/microsoft.graph.group?$select=id&$top=999`)).json()
    ).value as { id: string }[];
    const mine = new Set([...(await myUnifiedGroupIds()), ...owned.map((g) => g.id)]);
    const all = (
      await (
        await graphFetch(
          `/groups?$filter=groupTypes/any(c:c eq 'Unified')&$select=id,visibility&$top=50`,
        )
      ).json()
    ).value as { id: string; visibility: string | null }[];
    const foreign = all.find((g) => !mine.has(g.id) && g.visibility === "Private");
    if (!foreign) {
      // No private Microsoft 365 group in this tenant without the admin in it,
      // so the denial path cannot be exercised here.
      ctx.skip();
      return;
    }

    await expect(
      graphFetch(`/groups/${foreign.id}/sites/root?$select=id,webUrl`),
    ).rejects.toMatchObject({ status: 403, body: { error: { code: "accessDenied" } } });
  });

  it("a security group has no connected site (the Unified filter loses nothing)", async (ctx) => {
    // CORROBORATION, NOT PROOF, in the same spirit as the group-owner test
    // below: the resolver only asks /sites/root for Unified groups. If security
    // groups turned out to have sites too, that filter would be silently
    // dropping rows — this is the tripwire for that.
    const groups = (
      await (
        await graphFetch(
          `/groups?$filter=securityEnabled eq true and not(groupTypes/any(c:c eq 'Unified'))&$select=id&$top=1&$count=true`,
          { headers: { ConsistencyLevel: "eventual" } },
        )
      ).json()
    ).value as { id: string }[];
    if (groups.length === 0) {
      ctx.skip();
      return;
    }

    let webUrl: unknown;
    try {
      webUrl = (
        await (await graphFetch(`/groups/${groups[0].id}/sites/root`)).json()
      ).webUrl;
    } catch (err) {
      // Graph refusing the navigation is the expected outcome — but NOT via
      // 403 accessDenied, which means "a site exists and you may not read it".
      // Swallowing that would let this test pass while quietly proving the
      // opposite of its name.
      const e = err as { status?: number; body?: { error?: { code?: string } } };
      expect({ status: e.status, code: e.body?.error?.code }).not.toEqual({
        status: 403,
        code: "accessDenied",
      });
      return;
    }
    expect(webUrl).toBeUndefined();
  });
});

/**
 * Ownership plane: the two assumptions the design rests on, checked against
 * live Graph BEFORE any UI is built on them.
 */
describe("User Access — app/SP ownership query shapes (read-only)", () => {
  it("the BETA application cast exposes isDisabled — v1.0 does not", async () => {
    // A registration is disabled through `Application.isDisabled` — its own
    // switch, independent of the principal's accountEnabled — and that property
    // exists only on beta. If the resolver ever falls back to v1.0 the field is
    // absent and every owned app silently reads as "enabled".
    const res = await graphFetch(
      `https://graph.microsoft.com/beta/users/${meId}/ownedObjects/microsoft.graph.application?$select=id,appId,displayName,isDisabled,notes&$top=999`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    for (const app of body.value) {
      expect([true, false, null, undefined]).toContain(app.isDisabled);
    }
  });

  it("ownedObjects accepts the microsoft.graph.application cast + $select", async () => {
    const res = await graphFetch(
      `/users/${meId}/ownedObjects/microsoft.graph.application?$select=id,appId,displayName&$top=999`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    for (const app of body.value) {
      // The cast must actually filter — an unfiltered ownedObjects read would
      // also return groups and devices, which this plane must not show.
      expect(app["@odata.type"] ?? "#microsoft.graph.application").toBe(
        "#microsoft.graph.application",
      );
      expect(typeof app.id).toBe("string");
      expect(typeof app.appId).toBe("string");
    }
  });

  it("ownedObjects accepts the microsoft.graph.servicePrincipal cast + $select", async () => {
    const res = await graphFetch(
      `/users/${meId}/ownedObjects/microsoft.graph.servicePrincipal?$select=id,appId,displayName,servicePrincipalType,accountEnabled&$top=999`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    for (const sp of body.value) {
      expect(sp["@odata.type"] ?? "#microsoft.graph.servicePrincipal").toBe(
        "#microsoft.graph.servicePrincipal",
      );
      expect(typeof sp.id).toBe("string");
    }
  });

  it("ownedObjects accepts the microsoft.graph.group cast + $select", async () => {
    const res = await graphFetch(
      `/users/${meId}/ownedObjects/microsoft.graph.group?$select=id,displayName,securityEnabled,groupTypes,isAssignableToRole&$top=999`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    for (const g of body.value) {
      expect(g["@odata.type"] ?? "#microsoft.graph.group").toBe(
        "#microsoft.graph.group",
      );
      // Nullable on real Graph — null/absent both mean "not role-assignable".
      expect([true, false, null, undefined]).toContain(g.isAssignableToRole);
    }
  });

  it("owned devices come from /ownedDevices — the device cast is rejected", async () => {
    // Devices are NOT part of ownedObjects: the microsoft.graph.device cast
    // returns 400 Request_UnsupportedQuery (with or without $select), and an
    // uncast ownedObjects read returns applications, service principals and
    // tokenLifetimePolicy — never devices. The resolver therefore uses the
    // dedicated ownedDevices navigation. This test pins both halves.
    await expect(
      graphFetch(`/users/${meId}/ownedObjects/microsoft.graph.device`),
    ).rejects.toThrow(/400/);

    const res = await graphFetch(
      `/users/${meId}/ownedDevices?$select=id,displayName,operatingSystem,trustType,accountEnabled&$top=999`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
  });

  it("roleAssignments filters by a SERVICE PRINCIPAL principalId, not just a user", async () => {
    // The ownership plane tiers an owned app by what its service principal may
    // do, and a directory role held by the SP is the strongest such signal. The
    // same endpoint is already pinned for a user principal above; what is not
    // obvious is that the filter accepts a non-user principal. If it silently
    // returned nothing, privilege would be UNDER-reported — a false negative in
    // a security view, which is the failure worth a live test.
    const sps = (
      await (await graphFetch(`/servicePrincipals?$select=id&$top=1`)).json()
    ).value as { id: string }[];
    if (sps.length === 0) return;

    const res = await graphFetch(
      `/roleManagement/directory/roleAssignments?$filter=principalId eq '${sps[0].id}'&$expand=roleDefinition`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
  });

  it("appRoleAssignments on a service principal returns appRoleId + resourceId", async () => {
    const sps = (
      await (await graphFetch(`/servicePrincipals?$select=id&$top=1`)).json()
    ).value as { id: string }[];
    if (sps.length === 0) return;

    const body = await (
      await graphFetch(
        `/servicePrincipals/${sps[0].id}/appRoleAssignments?$select=appRoleId,resourceId,resourceDisplayName`,
      )
    ).json();
    expect(Array.isArray(body.value)).toBe(true);
    for (const a of body.value) {
      // Both GUIDs are required to resolve a permission NAME: the resource SP
      // publishes the appRoles, the appRoleId picks one out of it.
      expect(typeof a.appRoleId).toBe("string");
      expect(typeof a.resourceId).toBe("string");
    }
  });

  it("no application owner in this tenant is a group (via is always direct)", async () => {
    // CORROBORATION, NOT PROOF: this shows the DEV tenant has no group owners,
    // which is what the "via is always direct" simplification needs to hold.
    // Proving groups CANNOT be owners would require attempting a write, which
    // this read-only suite must not do. If a group ever shows up here, the
    // ownership plane needs a via-column and this test is the tripwire.
    const apps = (
      await (await graphFetch(`/applications?$select=id&$top=20`)).json()
    ).value as { id: string }[];

    for (const app of apps) {
      const owners = (
        await (
          await graphFetch(`/applications/${app.id}/owners?$select=id`)
        ).json()
      ).value as { "@odata.type"?: string }[];
      for (const owner of owners) {
        expect(owner["@odata.type"]).not.toBe("#microsoft.graph.group");
      }
    }
  });
});
