/**
 * Integration: the Graph reads T0 Protection rests on, against the real DEV tenant.
 *
 * Spec decision 49: Hard Deletion Protection (preview) is read from the beta property
 * `isHardDeleteProtectionEnabled`, which Microsoft documents as `$select`-only and
 * filterable with `eq` on users, groups, applications and service principals. What only
 * live Graph can settle is whether that read needs a permission of its own: this
 * session holds the ordinary directory scopes and no `HardDeletionSetting.*` scope, so a
 * 200 here means the page needs no new scope.
 *
 * It also runs every Graph read the page sends (`readDirectoryFacts`), the beta members and owners
 * reads of role-holding groups included (decisions 91, 96; that only beta returns service principals is pinned
 * in `permission-check.int.test.ts`), so a shape Graph stops accepting fails here instead of
 * turning into "unknown" on the page.
 *
 * The takeover preconditions (ADR 0014) add two reads: the owners of every listed application,
 * which runs with `readDirectoryFacts`, and a bulk read of groups by id, pinned here: `getByIds`
 * limited to groups must answer the three properties the rules judge a group by, and leave out
 * an id that no longer exists.
 *
 * Custom roles (ADR 0025): the custom-role list and the app consent policies their actions name.
 * The DEV tenant has no custom role, so the built-in policies are read by id as a custom role's
 * action would name them, and judged by the rule: its verdicts on Microsoft's own shapes are pinned.
 *
 * Azure Resource Graph (decision 48) is not covered: this session holds Graph tokens only.
 *
 * Read-only: nothing is written.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { GraphApiError } from "@/lib/errors";
import { readCustomRoleVerdicts } from "@/lib/tiering/customRoleReads";
import { admittedT0Permissions, type ConsentPolicy } from "@/lib/tiering/customRoleTier";
import { MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import type { DirectoryFacts } from "@/lib/tiering/t0Protection";
import { readDirectoryFacts } from "@/lib/tiering/t0ProtectionReads";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken, INTEGRATION_SCOPES } from "./auth.mjs";

const BETA = "https://graph.microsoft.com/beta";
const COLLECTIONS = ["users", "groups", "applications", "servicePrincipals"] as const;

let graphFetch: GraphFetch;

beforeAll(() => {
  graphFetch = createNodeGraphFetch(() => getToken());
});

describe("Hard Deletion Protection — beta read with ordinary scopes (decision 49)", () => {
  it("this session holds no HardDeletionSetting scope, so a 200 below proves none is needed", () => {
    expect((INTEGRATION_SCOPES as string[]).some((s) => s.startsWith("HardDeletionSetting."))).toBe(false);
  });

  it.each(COLLECTIONS)("%s: $filter=isHardDeleteProtectionEnabled eq true with $select answers 200", async (collection) => {
    const res = await graphFetch(
      `${BETA}/${collection}?$filter=isHardDeleteProtectionEnabled eq true&$select=id,isHardDeleteProtectionEnabled&$top=5`,
    );
    const page = await res.json();
    process.stderr.write(`\n[t0-protection] ${collection} with protection: ${page.value.length} on the first page\n`);
    for (const o of page.value) expect(o.isHardDeleteProtectionEnabled).toBe(true);
  });

  it.each(COLLECTIONS)("%s: $select projects the property (true, false or null) on an unfiltered read", async (collection) => {
    const res = await graphFetch(`${BETA}/${collection}?$select=id,isHardDeleteProtectionEnabled&$top=1`);
    const page = await res.json();
    expect(page.value.length).toBeGreaterThan(0);
    expect(page.value[0]).toHaveProperty("isHardDeleteProtectionEnabled");
    expect([true, false, null]).toContain(page.value[0].isHardDeleteProtectionEnabled);
  });
});

describe("T0 Protection — every Graph read the page sends", () => {
  let facts: DirectoryFacts;

  beforeAll(async () => {
    facts = await readDirectoryFacts(graphFetch, BETA);
  }, 120_000);

  it("reads every source that needs no licence", () => {
    const { caPolicies, caGroups, prefixGroups, activeRoles, members, owners, memberOf, ownedObjects, graphPermissions, servicePrincipalApps, appOwners, syncedRoleUsers, hdp } =
      facts;
    const reads = {
      caPolicies,
      caGroups,
      prefixGroups,
      activeRoles,
      members,
      owners,
      memberOf,
      ownedObjects,
      graphPermissions,
      servicePrincipalApps,
      appOwners,
      syncedRoleUsers,
      ...hdp,
    };
    for (const [name, read] of Object.entries(reads)) expect(read, name).toMatchObject({ ok: true });
  });

  it("reads the owners of every listed application, each owner with its type (ADR 0012)", () => {
    if (!facts.appOwners.ok) return;
    for (const [objectId, owners] of facts.appOwners.value) {
      // A string is a refused read: v1.0 must accept the $select on a service principal's and an application's owners.
      expect(typeof owners, `owners of ${objectId}`).not.toBe("string");
      if (typeof owners === "string") continue;
      for (const o of owners) expect(o["@odata.type"], o.id).toMatch(/^#microsoft\.graph\.\w+$/);
    }
    process.stderr.write(`\n[t0-protection] owners read for ${facts.appOwners.value.size} service principals and app registrations\n`);
  });

  it("getByIds, limited to groups, answers what the preconditions judge a group by, and no deleted id (ADR 0014)", async () => {
    const list = await graphFetch("/groups?$select=id,isAssignableToRole,onPremisesSyncEnabled&$top=20");
    const groups = ((await list.json()) as { value: { id: string; isAssignableToRole?: boolean | null; onPremisesSyncEnabled?: boolean | null }[] }).value;
    expect(groups.length).toBeGreaterThan(0);
    const gone = "00000000-0000-4000-8000-00000000dead";
    const res = await graphFetch("/directoryObjects/getByIds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [...groups.map((g) => g.id), gone], types: ["group"] }),
    });
    const answered = new Map(((await res.json()) as { value: Record<string, unknown>[] }).value.map((g) => [g.id as string, g]));
    expect(answered.has(gone)).toBe(false);
    for (const g of groups) {
      const got = answered.get(g.id);
      expect(got, g.id).toBeDefined();
      // The default projection must carry all three, or the rules would read "not role-assignable" and "cloud-only" for every group.
      for (const property of ["isAssignableToRole", "onPremisesSyncEnabled", "groupTypes"]) expect(got, `${g.id}.${property}`).toHaveProperty(property);
      expect(got!.isAssignableToRole ?? null).toBe(g.isAssignableToRole ?? null);
      expect(got!.onPremisesSyncEnabled ?? null).toBe(g.onPremisesSyncEnabled ?? null);
    }
    process.stderr.write(`\n[t0-protection] getByIds answered ${answered.size} of ${groups.length} groups, role-assignable: ${groups.filter((g) => g.isAssignableToRole === true).length}\n`);
  });

  it("reads the PIM role sources, or says the tenant has no P2", () => {
    for (const read of [facts.activeInstances, facts.eligibleRoles]) {
      expect(read.ok || read.unlicensed).toBe(true);
    }
  });

  it("expands every role assignment's principal with its type (the rules sort users from groups by it)", () => {
    if (!facts.activeRoles.ok) return;
    for (const g of facts.activeRoles.value) expect(g.principal?.["@odata.type"] ?? "deleted").toMatch(/^#microsoft\.graph\.|deleted/);
  });

  it("reads every role-holding group's members and owners on beta, each with its type, service principals named (decisions 91, 96)", () => {
    for (const [read, relation] of [[facts.members, "members"], [facts.owners, "owners"]] as const) {
      if (!read.ok) continue;
      let servicePrincipals = 0;
      for (const [groupId, principals] of read.value) {
        // A string is a refused read: beta must accept the same $select on the mixed collection as v1.0.
        expect(typeof principals, `${relation} of ${groupId}`).not.toBe("string");
        if (typeof principals === "string") continue;
        for (const p of principals) {
          expect(p["@odata.type"], p.id).toMatch(/^#microsoft\.graph\.\w+$/);
          if (p["@odata.type"] !== "#microsoft.graph.servicePrincipal") continue;
          servicePrincipals++;
          expect(p.displayName, p.id).toBeTruthy();
        }
      }
      process.stderr.write(`\n[t0-protection] service principals among role-holding groups' ${relation}: ${servicePrincipals}\n`);
    }
  });

  it("projects every member's and owner's sync state on the mixed collection (decision 74 relies on it)", () => {
    for (const read of [facts.members, facts.owners]) {
      if (!read.ok) continue;
      for (const principals of read.value.values()) {
        if (typeof principals === "string") continue;
        for (const p of principals) if (p["@odata.type"]?.endsWith(".user")) expect(p).toHaveProperty("onPremisesSyncEnabled");
      }
    }
  });

  it("projects isAssignableToRole on every group of a user's memberOf and ownedObjects read (decision 87 relies on it)", () => {
    for (const read of [facts.memberOf, facts.ownedObjects]) {
      if (!read.ok) continue;
      for (const groups of read.value.values()) {
        if (typeof groups === "string") continue;
        for (const g of groups) expect(g).toHaveProperty("isAssignableToRole");
      }
    }
  });

  it("has a schedule instance for every direct active role assignment (decision 29 relies on it)", () => {
    if (!facts.activeRoles.ok || !facts.activeInstances.ok) return;
    const key = (g: { principalId: string; roleDefinitionId: string; directoryScopeId?: string | null }) =>
      `${g.principalId}|${g.roleDefinitionId}|${g.directoryScopeId ?? "/"}`.toLowerCase();
    const instances = new Set(facts.activeInstances.value.map(key));
    const missing = facts.activeRoles.value.filter((g) => !instances.has(key(g)));
    expect(missing).toEqual([]);
    for (const i of facts.activeInstances.value) expect(i).toHaveProperty("assignmentType");
  });

  it("reports PIM for Groups eligibility (not asserted: this session holds no PrivilegedEligibilitySchedule scope)", () => {
    const read = facts.groupEligibility;
    process.stderr.write(`\n[t0-protection] PIM for Groups eligibility: ${read.ok ? "read" : read.reason}\n`);
  });

  it("answers 404 for the app registration of an app registered elsewhere (read as: none to protect)", async () => {
    await expect(graphFetch(`/applications(appId='${MICROSOFT_GRAPH_APP_ID}')?$select=id,displayName`)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("Custom roles and their app consent policies (ADR 0025)", () => {
  const policy = async (id: string): Promise<ConsentPolicy> =>
    (await (await graphFetch(`/policies/permissionGrantPolicies/${id}`)).json()) as ConsentPolicy;

  it("this session holds Policy.Read.PermissionGrant, which the policy reads need (Policy.Read.All answers 403)", () => {
    expect(INTEGRATION_SCOPES as string[]).toContain("Policy.Read.PermissionGrant");
  });

  it("reads the custom roles with the filter and projection the page sends", async () => {
    const verdicts = await readCustomRoleVerdicts(graphFetch);
    expect(verdicts).toMatchObject({ ok: true });
    if (verdicts.ok) process.stderr.write(`\n[t0-protection] custom roles: ${verdicts.value.length}, T0: ${verdicts.value.filter((v) => v.tier === "t0").length}\n`);
  });

  it("a plain GET of a policy carries its includes and excludes, and the rule judges Microsoft's own policies as expected", async () => {
    const companyAdmin = await policy("microsoft-company-admin");
    expect(Array.isArray(companyAdmin.includes)).toBe(true);
    expect(Array.isArray(companyAdmin.excludes)).toBe(true);
    // Global Administrator's policy admits every Graph application permission …
    expect(admittedT0Permissions(companyAdmin)).toBe("all");
    expect(admittedT0Permissions(await policy("microsoft-all-application-permissions"))).toBe("all");
    expect(admittedT0Permissions(await policy("microsoft-all-application-permissions-verified"))).toBe("all");
    // … Application Administrator's excludes Microsoft Graph's application permissions.
    expect(admittedT0Permissions(await policy("microsoft-application-admin"))).toEqual([]);
  });

  it("refuses $expand=includes,excludes, which is why the read is a plain GET (tripwire)", async () => {
    const refused = await graphFetch("/policies/permissionGrantPolicies/microsoft-company-admin?$expand=includes,excludes").then(
      () => null,
      (err: unknown) => err,
    );
    expect(refused).toBeInstanceOf(GraphApiError);
    expect((refused as GraphApiError).status).toBe(400);
  });

  it("answers 404 for a policy that does not exist, which the rule reads as 'no longer exists'", async () => {
    const gone = await graphFetch("/policies/permissionGrantPolicies/idemflow-int-no-such-policy").then(
      () => null,
      (err: unknown) => err,
    );
    expect((gone as GraphApiError | null)?.status).toBe(404);
  });
});
