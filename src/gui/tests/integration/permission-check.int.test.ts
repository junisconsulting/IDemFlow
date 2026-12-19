/**
 * Integration: the Permission Check's Graph shapes against the real DEV tenant.
 *
 * The unit tests prove the path rules on synthetic payloads; what only live
 * Graph can settle is whether the reverse-index reads are ACCEPTED in the
 * exact shape the resolver sends, and whether the platform facts it rests on
 * still hold. Two of them are tripwires — they assert a limitation, so the
 * test goes red when Microsoft lifts it and the workaround can go:
 *
 * - `appRoleAssignedTo` cannot be filtered by `appRoleId` (the selection is
 *   applied client-side);
 * - v1.0 group members leave out service principals (the resolver reads beta).
 *
 * Also reports the first-page sizes of the two API-permission reads on stderr
 * (backlog P31 b): a DEV tenant rarely holds enough objects to show a cap, so a
 * short page with no nextLink proves nothing about the ceiling.
 *
 * Writes one ephemeral, non-role-assignable security group (sweeper marker
 * `grp-int-st-inttest…`) with the test app's own service principal as its only
 * member; deleted in afterAll.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { buildGroupName } from "@/lib/naming";
import {
  OBJECT_SELECT,
  fetchApiCatalog,
  fetchRoleOptions,
  runPermissionCheck,
} from "@/lib/access/resolvers/permissionCheck";
import { toHolder } from "@/lib/access/permissionCheck";
import type { DirectoryObjectInfo } from "@/lib/access/permissionCheck";
import { applicationPermissionEntry } from "@/lib/tiering/roleTiering";
import { tenantHasEntraPremium } from "./premium";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken, getIntegrationConfig } from "./auth.mjs";

const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const GLOBAL_ADMINISTRATOR = "62e90394-69f5-4237-9190-012177145e10";
const BETA = "https://graph.microsoft.com/beta";

let graphFetch: GraphFetch;
let graphSpId: string;
/** The integration test app's own service principal — its admin consent is a known grant. */
let testAppSp: { id: string; appId: string };
let groupId: string | null = null;

const runId = Date.now().toString(36);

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

/** Poll until `check` is true — directory writes replicate with a delay. */
async function until(check: () => Promise<boolean>, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  return false;
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  const catalog = await fetchApiCatalog(graphFetch, GRAPH_APP_ID);
  graphSpId = catalog!.resource.id;
  const { clientId } = getIntegrationConfig();
  const res = await graphFetch(`/servicePrincipals?$filter=appId eq '${clientId}'&$select=id,appId`);
  testAppSp = (await res.json()).value[0];
});

afterAll(async () => {
  if (groupId) {
    await graphFetch(`/groups/${groupId}`, { method: "DELETE" }).catch(
      () => undefined, // leftover is picked up by the sweeper
    );
  }
});

describe("Permission Check — API permissions", () => {
  it("reads Microsoft Graph's catalog and merges the application and delegated name", async () => {
    const catalog = await fetchApiCatalog(graphFetch, GRAPH_APP_ID);
    const sites = catalog!.options.find((o) => o.name === "Sites.ReadWrite.All");
    expect(sites).toMatchObject({ hasDelegated: true });
    expect(sites!.appRoleIds).toHaveLength(1);
  });

  it("tiers a Graph application permission by its appRole id from the tier data", async () => {
    const catalog = await fetchApiCatalog(graphFetch, GRAPH_APP_ID);
    const sites = catalog!.options.find((o) => o.name === "Sites.ReadWrite.All")!;
    // The tier data's entry for Graph's own appRole id is this permission: the
    // ids match, so the lookup needs no name fallback.
    const entry = applicationPermissionEntry(GRAPH_APP_ID, { id: sites.appRoleIds[0] });
    expect(entry?.name).toBe("Sites.ReadWrite.All");
    expect(sites.tier).toBe(entry!.tier);
  });

  it("appRoleAssignedTo answers the resolver's shape (page size reported)", async () => {
    const res = await graphFetch(
      `/servicePrincipals/${graphSpId}/appRoleAssignedTo?$select=id,appRoleId,principalId,principalType,principalDisplayName&$top=999`,
    );
    const page = await res.json();
    process.stderr.write(
      `\n[permission-check] appRoleAssignedTo first page: ${page.value.length} items, nextLink: ${Boolean(page["@odata.nextLink"])}\n`,
    );
    // The DEV tenant's service principals hold Graph application permissions.
    expect(page.value.length).toBeGreaterThan(0);
    for (const a of page.value) {
      expect(typeof a.appRoleId).toBe("string");
      expect(typeof a.principalId).toBe("string");
      expect(["ServicePrincipal", "User", "Group"]).toContain(a.principalType);
    }
  });

  it("TRIPWIRE: appRoleAssignedTo cannot be filtered by appRoleId", async () => {
    const anyRoleId = "9492366f-7969-46a4-8d15-ed1a20078fff"; // Sites.ReadWrite.All (application)
    const status = await statusOf(
      `/servicePrincipals/${graphSpId}/appRoleAssignedTo?$filter=appRoleId eq ${anyRoleId}`,
    );
    // Microsoft documents id, principalDisplayName and resourceId as the only
    // filterable properties. If this starts to succeed, the selection could
    // move server-side and the full read could go.
    expect(status).not.toBe(0);
  });

  it("oauth2PermissionGrants filter by resourceId, with scope as one string (page size reported)", async () => {
    const res = await graphFetch(`/oauth2PermissionGrants?$filter=resourceId eq '${graphSpId}'&$top=999`);
    const page = await res.json();
    process.stderr.write(
      `\n[permission-check] oauth2PermissionGrants first page: ${page.value.length} items, nextLink: ${Boolean(page["@odata.nextLink"])}\n`,
    );
    // The test app's own admin consent to Graph is one of them.
    expect(page.value.length).toBeGreaterThan(0);
    for (const g of page.value) {
      expect(g.resourceId).toBe(graphSpId);
      expect(typeof g.scope).toBe("string");
      expect(["AllPrincipals", "Principal"]).toContain(g.consentType);
    }
  });

  it("getByIds returns what toHolder needs: Microsoft Graph is a Microsoft service principal", async () => {
    const res = await graphFetch("/directoryObjects/getByIds", {
      method: "POST",
      body: JSON.stringify({ ids: [graphSpId] }),
    });
    const [object] = (await res.json()).value as DirectoryObjectInfo[];
    // Role Assignments tells a managed identity from an app by it (spec role-assignments-tasks, decision 24).
    expect(object.servicePrincipalType).toBe("Application");
    expect(toHolder(object)).toMatchObject({
      kind: "servicePrincipal",
      subtitle: GRAPH_APP_ID,
      isMicrosoft: true,
      isDisabled: false,
    });
  });

  it("end to end: the test app's own admin consent is an admin-consent row, its owners readable", async () => {
    const catalog = await fetchApiCatalog(graphFetch, GRAPH_APP_ID);
    // A scope the admin consent really holds: a re-granted consent carries only the declared
    // scopes, and the rest come per user (seen 2026-12-05, Directory.Read.All had moved there).
    const grants = (await (await graphFetch(
      `/oauth2PermissionGrants?$filter=clientId eq '${testAppSp.id}' and consentType eq 'AllPrincipals'`,
    )).json()).value as { resourceId: string; scope: string }[];
    const consented = grants.find((g) => g.resourceId === graphSpId)!.scope.split(" ").filter(Boolean);
    const result = await runPermissionCheck(
      graphFetch,
      BETA,
      {
        category: "apiPermissions",
        resource: catalog!.resource,
        permissions: catalog!.options.filter((o) => o.name === consented[0]),
      },
      () => undefined,
    );
    const own = result.rows.find((r) => r.holder.id === testAppSp.id && r.relation === "adminConsent");
    expect(own).toMatchObject({ rightType: "delegated", onBehalfOf: { kind: "allUsers" } });
    // Every owner set was read (batched, alternate key included). The Microsoft
    // apps in this result have no app registration here: their 404 must count
    // as "no owners", so nothing may come back as unreadable.
    expect(result.unreadable).toEqual([]);
    expect(result.pimStatus).toBeNull();
  });

  it("getByIds resolves an administrative unit — the source of the Scope column's AU names", async (ctx) => {
    const res = await graphFetch("/directory/administrativeUnits?$select=id,displayName&$top=1");
    const [au] = (await res.json()).value as { id: string; displayName: string }[];
    // A tenant without administrative units cannot show this.
    if (!au) ctx.skip();
    const byIds = await graphFetch("/directoryObjects/getByIds", {
      method: "POST",
      body: JSON.stringify({ ids: [au.id] }),
    });
    const [object] = (await byIds.json()).value as DirectoryObjectInfo[];
    expect(object).toMatchObject({ id: au.id, displayName: au.displayName });
  });
});

describe("Permission Check — Entra roles", () => {
  it("reads every role definition with its tier", async () => {
    const roles = await fetchRoleOptions(graphFetch);
    expect(roles.find((r) => r.id === GLOBAL_ADMINISTRATOR)).toMatchObject({
      displayName: "Global Administrator",
      isBuiltIn: true,
      tier: "t0",
    });
  });

  it("marks a custom role as not built in and unclassified", async (ctx) => {
    const custom = (await fetchRoleOptions(graphFetch)).find((r) => !r.isBuiltIn);
    // A tenant without custom roles cannot show this.
    if (!custom) ctx.skip();
    expect(custom!.tier).toBeNull();
  });

  it("end to end: Global Administrator has a direct holder, and PIM reads or degrades", async () => {
    const roles = await fetchRoleOptions(graphFetch);
    const result = await runPermissionCheck(
      graphFetch,
      BETA,
      { category: "entraRoles", roles: roles.filter((r) => r.id === GLOBAL_ADMINISTRATOR) },
      () => undefined,
    );
    // Resolved through getByIds: an unresolved holder would read "unknown".
    expect(
      result.rows.some(
        (r) => r.relation === "direct" && r.rightType === "role" && r.tier === "t0" && r.holder.kind !== "unknown",
      ),
    ).toBe(true);
    // Either PIM answered, or it said "no licence" — never an unexplained failure.
    expect(["ok", "unlicensed"]).toContain(result.pimStatus);
  });

  it("without Entra ID premium, PIM is reported as unlicensed", async (ctx) => {
    if (await tenantHasEntraPremium(graphFetch)) ctx.skip();
    const roles = await fetchRoleOptions(graphFetch);
    const result = await runPermissionCheck(
      graphFetch,
      BETA,
      { category: "entraRoles", roles: roles.filter((r) => r.id === GLOBAL_ADMINISTRATOR) },
      () => undefined,
    );
    expect(result.pimStatus).toBe("unlicensed");
  });
});

describe("Permission Check — group members", () => {
  it("TRIPWIRE: v1.0 leaves a service principal member out, beta returns it", async () => {
    const name = buildGroupName({ family: "int-st", scope: `inttest${runId}pc`, roleName: "devicereader" });
    const created = await graphFetch("/groups", {
      method: "POST",
      body: JSON.stringify({
        displayName: name,
        description: `IDemFlow integration test fixture (run ${runId}) — safe to delete`,
        mailEnabled: false,
        mailNickname: name,
        securityEnabled: true,
      }),
    });
    groupId = (await created.json()).id;
    await graphFetch(`/groups/${groupId}/members/$ref`, {
      method: "POST",
      body: JSON.stringify({ "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${testAppSp.id}` }),
    });

    // The resolver's own read: its $select on beta.
    const members = async (base: string) => {
      const res = await graphFetch(`${base}/groups/${groupId}/members?$select=${OBJECT_SELECT}&$top=999`);
      return (await res.json()).value as DirectoryObjectInfo[];
    };
    // Wait for replication on beta, the endpoint that does list the member.
    expect(await until(async () => (await members(BETA)).some((m) => m.id === testAppSp.id))).toBe(true);
    // It must arrive typed: without @odata.type the member reads "unknown"
    // and would be dropped from a role group.
    const member = (await members(BETA)).find((m) => m.id === testAppSp.id)!;
    expect(toHolder(member).kind).toBe("servicePrincipal");
    // Once beta sees it, v1.0 is reading the same group — and still omits it.
    expect((await members("")).map((m) => m.id)).not.toContain(testAppSp.id);
  });
});
