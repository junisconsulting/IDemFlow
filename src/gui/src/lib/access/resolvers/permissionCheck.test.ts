/**
 * Guard: the Permission Check never writes to a tenant.
 *
 * It is a read-only page, and the Graph token cannot enforce that — it
 * carries every delegated scope the tenant consented to IDemFlow, write
 * scopes of other pages included. So the property is pinned on the requests
 * themselves: both kinds of run go through a fake graphFetch that records
 * every call, and anything other than a GET, a `getByIds` lookup or a
 * `$batch` of GETs fails the test.
 *
 * The fake throws on any endpoint it does not know. A new call therefore
 * cannot slip in unnoticed: whoever adds one has to add it here, which is
 * the moment to check that it is a read.
 */
import { describe, expect, it } from "vitest";
import {
  fetchApiCatalog,
  fetchRoleOptions,
  runPermissionCheck,
} from "@/lib/access/resolvers/permissionCheck";
import { runWatch } from "@/lib/access/resolvers/permissionWatch";
import { watchRightIds } from "@/lib/access/permissionWatch";
import type { GraphFetchFn } from "@/lib/graphHelpers";

const BETA = "https://graph.microsoft.com/beta";
const API = "00000000-0000-0000-0000-00000000000a";
const SP = "00000000-0000-0000-0000-000000000001";
const GROUP = "00000000-0000-0000-0000-000000000002";
const USER = "00000000-0000-0000-0000-000000000003";
const AU = "00000000-0000-0000-0000-000000000004";
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";

const OBJECTS: Record<string, object> = {
  [SP]: { id: SP, "@odata.type": "#microsoft.graph.servicePrincipal", displayName: "App", appId: "app-1", servicePrincipalType: "Application" },
  [GROUP]: { id: GROUP, "@odata.type": "#microsoft.graph.group", displayName: "Group" },
  [USER]: { id: USER, "@odata.type": "#microsoft.graph.user", displayName: "User", userPrincipalName: "user@contoso.com" },
  [AU]: { id: AU, "@odata.type": "#microsoft.graph.administrativeUnit", displayName: "Finance" },
};

/** A tenant with a holder on every path, so every read of both runs is made. */
function respond(url: string, body: string | undefined): unknown {
  if (url.startsWith("/servicePrincipals?$filter=appId"))
    return {
      value: [
        {
          id: API,
          appId: "api",
          displayName: "API",
          appRoles: [{ id: "r1", value: "Mail.Read", isEnabled: true, allowedMemberTypes: ["Application", "User"] }],
          oauth2PermissionScopes: [{ id: "s1", value: "Mail.Read", isEnabled: true }],
        },
      ],
    };
  if (url.startsWith("/roleManagement/directory/roleDefinitions"))
    return { value: [{ id: GLOBAL_ADMIN, displayName: "Global Administrator", isBuiltIn: true, templateId: GLOBAL_ADMIN }] };
  if (url.startsWith(`/servicePrincipals/${API}/appRoleAssignedTo`))
    return {
      value: [
        { id: "a1", appRoleId: "r1", principalId: SP, principalType: "ServicePrincipal" },
        { id: "a2", appRoleId: "r1", principalId: GROUP, principalType: "Group" },
      ],
    };
  if (url.startsWith("/oauth2PermissionGrants"))
    return { value: [{ id: "g1", clientId: SP, consentType: "Principal", principalId: USER, scope: "Mail.Read" }] };
  if (url.startsWith("/roleManagement/directory/roleAssignments"))
    return {
      value: [
        { id: "ra1", roleDefinitionId: GLOBAL_ADMIN, principalId: GROUP, directoryScopeId: "/" },
        { id: "ra2", roleDefinitionId: GLOBAL_ADMIN, principalId: SP, directoryScopeId: `/administrativeUnits/${AU}` },
      ],
    };
  if (url.startsWith("/roleManagement/directory/roleEligibilityScheduleInstances"))
    return { value: [{ id: "e1", roleDefinitionId: GLOBAL_ADMIN, principalId: USER, directoryScopeId: "/", memberType: "Direct" }] };
  if (url.startsWith("/roleManagement/directory/roleAssignmentScheduleInstances"))
    return { value: [{ roleAssignmentOriginId: "ra1", assignmentType: "Assigned" }] };
  if (url.startsWith("/auditLogs/directoryAudits")) return { value: [] };
  if (url.startsWith(`${BETA}/groups/`)) return { value: url.includes("/members") ? [OBJECTS[USER]] : [] };
  if (url.startsWith("/identityGovernance/privilegedAccess/group/eligibilitySchedules")) return { value: [] };
  if (url.startsWith("/identityGovernance/privilegedAccess/group/assignmentScheduleInstances")) return { value: [] };
  if (url === "/directoryObjects/getByIds") {
    const { ids } = JSON.parse(body!) as { ids: string[] };
    return { value: ids.map((id) => OBJECTS[id]).filter(Boolean) };
  }
  if (url === "/$batch") {
    const { requests } = JSON.parse(body!) as { requests: { id: string }[] };
    return { responses: requests.map((r) => ({ id: r.id, status: 200, body: { value: [] } })) };
  }
  throw new Error(`Unexpected Graph call — add it here only after checking it is a read: ${url}`);
}

/** A fake graphFetch that records every call and answers from `respond`. */
function recordingFetch() {
  const calls: { method: string; url: string; body?: string }[] = [];
  const graphFetch: GraphFetchFn = async (url, options) => {
    const body = typeof options?.body === "string" ? options.body : undefined;
    calls.push({ method: (options?.method ?? "GET").toUpperCase(), url, body });
    return new Response(JSON.stringify(respond(url, body)), { status: 200 });
  };
  return { calls, graphFetch };
}

/** Every call is a GET, a getByIds lookup or a $batch of GETs. */
function expectReadsOnly(calls: { method: string; url: string; body?: string }[]) {
  for (const call of calls) {
    if (call.method === "GET") continue;
    expect(call.method, call.url).toBe("POST");
    expect(["/directoryObjects/getByIds", "/$batch"], call.url).toContain(call.url);
    if (call.url === "/$batch") {
      const { requests } = JSON.parse(call.body!) as { requests: { method: string }[] };
      expect(requests.every((r) => r.method === "GET")).toBe(true);
    }
  }
}

describe("Permission Check — read-only guard", () => {
  it("sends only GETs, getByIds lookups and $batch envelopes of GETs", async () => {
    const { calls, graphFetch } = recordingFetch();

    const catalog = await fetchApiCatalog(graphFetch, "api");
    await runPermissionCheck(
      graphFetch,
      BETA,
      { category: "apiPermissions", resource: catalog!.resource, permissions: catalog!.options },
      () => undefined,
    );
    const roles = await fetchRoleOptions(graphFetch);
    await runPermissionCheck(graphFetch, BETA, { category: "entraRoles", roles }, () => undefined);

    // Anchor: every read path was actually taken, or "no write seen" proves nothing.
    for (const read of [
      "appRoleAssignedTo",
      "/oauth2PermissionGrants",
      "/roleAssignments",
      "/roleEligibilityScheduleInstances",
      "/members",
      "/owners",
      "/eligibilitySchedules",
      "/directoryObjects/getByIds",
      "/$batch",
    ]) {
      expect(calls.some((c) => c.url.includes(read)), `read not exercised: ${read}`).toBe(true);
    }

    expectReadsOnly(calls);
  });

  it("stays read-only in a Permission Watch run, activation and audit reads included", async () => {
    const { calls, graphFetch } = recordingFetch();
    const catalog = await fetchApiCatalog(graphFetch, "api");
    const roles = await fetchRoleOptions(graphFetch);
    const selection = [
      { category: "apiPermissions" as const, resource: catalog!.resource, permissions: catalog!.options },
      { category: "entraRoles" as const, roles },
    ];
    // A previous run that saw nobody: every holder is new, so the audit log is read too.
    const result = await runWatch(graphFetch, BETA, {
      selection,
      audience: "",
      previousState: { rights: watchRightIds(selection), audience: "", keys: [], gaps: [], takenAt: "2026-09-30T08:00:00Z", failingSince: null },
      now: "2026-09-30T12:00:00Z",
    });
    expect(result.mail).toBe("alert");
    // Every read answered: an unknown endpoint would have surfaced as a gap here.
    expect(result.unreadable).toEqual([]);

    for (const read of [
      "/roleAssignmentScheduleInstances",
      "/group/assignmentScheduleInstances",
      "/auditLogs/directoryAudits",
      "/directoryObjects/getByIds",
      "/$batch",
    ]) {
      expect(calls.some((c) => c.url.includes(read)), `read not exercised: ${read}`).toBe(true);
    }
    expectReadsOnly(calls);
  });
});
