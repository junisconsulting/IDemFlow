/**
 * Characterization tests for the API-permission write engine.
 *
 * These exist because every operation here is a read-modify-write over a
 * container Graph replaces wholesale, and the failure mode is silent: a wrong
 * body does not error, it deletes permissions nobody asked to remove. The
 * engine takes its GraphFetch as an argument precisely so this can be pinned
 * without a tenant.
 *
 * What is asserted is the REQUEST SHAPE — endpoint, method and body — because
 * that is the contract with Graph. If any of these change, they must change
 * deliberately.
 */

import { describe, it, expect } from "vitest";
import { applyPermissionOperations } from "../src/hooks/useApiPermissionActions";
import { GraphApiError } from "../src/lib/errors";
import type { GraphFetch } from "../src/lib/graph/executeGraphFetch";
import type { PermissionOperation, PermissionRef } from "../src/types/apiPermission";

const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const GRAPH_SP_ID = "sp-graph";
const APP_OBJECT_ID = "app-object-1";
const CLIENT_SP_ID = "client-sp-1";

interface RecordedCall {
  endpoint: string;
  method: string;
  body: unknown;
}

/**
 * A GraphFetch that answers from a lookup table and records every call.
 *
 * `routes` is matched by substring on the endpoint, most-specific first, so a
 * test only has to describe the reads it cares about.
 */
function fakeGraph(routes: { match: string; method?: string; body?: unknown; throws?: unknown }[]) {
  const calls: RecordedCall[] = [];

  const graphFetch: GraphFetch = async (endpoint, options) => {
    const method = options?.method ?? "GET";
    calls.push({
      endpoint,
      method,
      body: options?.body ? JSON.parse(options.body as string) : undefined,
    });

    const route = routes.find(
      (r) => endpoint.includes(r.match) && (r.method ?? "GET") === method,
    );
    if (route?.throws) throw route.throws;
    return new Response(JSON.stringify(route?.body ?? {}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  return { graphFetch, calls };
}

const context = {
  applicationObjectId: APP_OBJECT_ID,
  appId: "client-app-id",
  servicePrincipalId: CLIENT_SP_ID,
};

const mailSend: PermissionRef = {
  resourceAppId: GRAPH_APP_ID,
  resourceId: GRAPH_SP_ID,
  resourceDisplayName: "Microsoft Graph",
  permissionId: "role-mail-send",
  name: "Mail.Send",
  type: "Application",
};

const userRead: PermissionRef = {
  resourceAppId: GRAPH_APP_ID,
  resourceId: GRAPH_SP_ID,
  resourceDisplayName: "Microsoft Graph",
  permissionId: "scope-user-read",
  name: "User.Read",
  type: "Delegated",
};

describe("update-declaration", () => {
  it("PATCHes the LIVE collection merged with the change, not just the addition", () => {
    // The destructive assumption this whole feature rests on: Graph replaces
    // requiredResourceAccess wholesale, so anything missing from the body is
    // deleted from the tenant.
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/applications/app-object-1?$select=requiredResourceAccess",
        body: {
          requiredResourceAccess: [
            {
              resourceAppId: "some-other-api",
              resourceAccess: [{ id: "pre-existing", type: "Role" }],
            },
          ],
        },
      },
    ]);

    const operations: PermissionOperation[] = [
      { kind: "update-declaration", add: [mailSend], remove: [] },
    ];

    return applyPermissionOperations(graphFetch, context, operations).then((results) => {
      expect(results[0].outcome).toBe("applied");

      const patch = calls.find((c) => c.method === "PATCH")!;
      expect(patch.endpoint).toBe("/applications/app-object-1");
      expect(patch.body).toEqual({
        requiredResourceAccess: [
          // The permission that was already there SURVIVES.
          { resourceAppId: "some-other-api", resourceAccess: [{ id: "pre-existing", type: "Role" }] },
          { resourceAppId: GRAPH_APP_ID, resourceAccess: [{ id: "role-mail-send", type: "Role" }] },
        ],
      });
    });
  });

  it("reads live state immediately before the write", async () => {
    const { graphFetch, calls } = fakeGraph([
      { match: "requiredResourceAccess", body: { requiredResourceAccess: [] } },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      { kind: "update-declaration", add: [mailSend], remove: [] },
    ]);

    expect(calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
  });
});

describe("grant-delegated", () => {
  it("PATCHes an existing tenant-wide grant, merging onto the live scope string", async () => {
    // Entra permits exactly one AllPrincipals grant per (client, resource):
    // a second POST would fail, so the create-vs-patch branch is mandatory.
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/oauth2PermissionGrants?$filter=clientId",
        body: {
          value: [
            {
              id: "grant-1",
              clientId: CLIENT_SP_ID,
              resourceId: GRAPH_SP_ID,
              consentType: "AllPrincipals",
              scope: "Mail.Read",
            },
          ],
        },
      },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      {
        kind: "grant-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        permissions: [userRead],
      },
    ]);

    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.endpoint).toBe("/oauth2PermissionGrants/grant-1");
    // The scope another admin consented to is preserved.
    expect(patch.body).toEqual({ scope: "Mail.Read User.Read" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("follows @odata.nextLink before deciding there is no tenant-wide grant", async () => {
    // Graph emits one grant object per (client, resource, user), so a widely
    // user-consented app easily fills a page with `Principal` grants. Reading
    // only the first page would hide the single AllPrincipals grant and turn a
    // scope merge into a second tenant-wide grant.
    const { graphFetch, calls } = fakeGraph([
      {
        match: "$skiptoken",
        body: {
          value: [
            {
              id: "grant-tenant-wide",
              clientId: CLIENT_SP_ID,
              resourceId: GRAPH_SP_ID,
              consentType: "AllPrincipals",
              scope: "Mail.Read",
            },
          ],
        },
      },
      {
        match: "/oauth2PermissionGrants?$filter=clientId",
        body: {
          value: [
            {
              id: "grant-per-user",
              clientId: CLIENT_SP_ID,
              resourceId: GRAPH_SP_ID,
              consentType: "Principal",
              principalId: "user-1",
              scope: "User.Read",
            },
          ],
          "@odata.nextLink":
            "https://graph.microsoft.com/v1.0/oauth2PermissionGrants?$skiptoken=page2",
        },
      },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      {
        kind: "grant-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        permissions: [userRead],
      },
    ]);

    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.endpoint).toBe("/oauth2PermissionGrants/grant-tenant-wide");
    expect(patch.body).toEqual({ scope: "Mail.Read User.Read" });
    // The per-user grant on page one is never touched: different record,
    // different revocation semantics.
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("POSTs a new grant when the resource has none", async () => {
    const { graphFetch, calls } = fakeGraph([
      { match: "/oauth2PermissionGrants?$filter=clientId", body: { value: [] } },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      {
        kind: "grant-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        permissions: [userRead],
      },
    ]);

    const post = calls.find((c) => c.method === "POST")!;
    expect(post.endpoint).toBe("/oauth2PermissionGrants");
    expect(post.body).toEqual({
      clientId: CLIENT_SP_ID,
      consentType: "AllPrincipals",
      principalId: null,
      resourceId: GRAPH_SP_ID,
      scope: "User.Read",
    });
  });

  it("does not touch a per-user grant when consenting tenant-wide", async () => {
    // Different record, different revocation semantics — merging them would
    // silently widen one user's consent to the whole tenant.
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/oauth2PermissionGrants?$filter=clientId",
        body: {
          value: [
            {
              id: "user-grant",
              clientId: CLIENT_SP_ID,
              resourceId: GRAPH_SP_ID,
              consentType: "Principal",
              scope: "Mail.Read",
            },
          ],
        },
      },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      {
        kind: "grant-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        permissions: [userRead],
      },
    ]);

    expect(calls.some((c) => c.endpoint.includes("user-grant"))).toBe(false);
    expect(calls.find((c) => c.method === "POST")).toBeDefined();
  });
});

describe("revoke-delegated", () => {
  it("DELETEs the grant when the last scope is removed", async () => {
    // A grant with an empty scope authorises nothing and would linger as an
    // orphan every later read has to explain away.
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/oauth2PermissionGrants?$filter=clientId",
        body: {
          value: [
            {
              id: "grant-1",
              clientId: CLIENT_SP_ID,
              resourceId: GRAPH_SP_ID,
              consentType: "AllPrincipals",
              scope: "User.Read",
            },
          ],
        },
      },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      {
        kind: "revoke-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        grantId: "grant-1",
        permissions: [userRead],
      },
    ]);

    const del = calls.find((c) => c.method === "DELETE")!;
    expect(del.endpoint).toBe("/oauth2PermissionGrants/grant-1");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("PATCHes the remaining scopes when others survive", async () => {
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/oauth2PermissionGrants?$filter=clientId",
        body: {
          value: [
            {
              id: "grant-1",
              clientId: CLIENT_SP_ID,
              resourceId: GRAPH_SP_ID,
              consentType: "AllPrincipals",
              // Mail.ReadWrite must survive removing Mail.Read — the
              // whole-token bug, asserted end to end.
              scope: "Mail.ReadWrite User.Read Mail.Read",
            },
          ],
        },
      },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      {
        kind: "revoke-delegated",
        resourceId: GRAPH_SP_ID,
        resourceDisplayName: "Microsoft Graph",
        grantId: "grant-1",
        permissions: [{ ...userRead, name: "Mail.Read" }],
      },
    ]);

    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.body).toEqual({ scope: "Mail.ReadWrite User.Read" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("grant-app-role", () => {
  it("skips a permission that is already assigned instead of creating a duplicate", async () => {
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/appRoleAssignments",
        body: {
          value: [{ id: "a1", appRoleId: "role-mail-send", resourceId: GRAPH_SP_ID }],
        },
      },
    ]);

    const results = await applyPermissionOperations(graphFetch, context, [
      { kind: "grant-app-role", permission: mailSend },
    ]);

    expect(results[0].outcome).toBe("skipped");
    expect(results[0].skipReason).toBe("Already granted.");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("POSTs the assignment with the principal as its own subject", async () => {
    const { graphFetch, calls } = fakeGraph([
      { match: "/appRoleAssignments", body: { value: [] } },
    ]);

    await applyPermissionOperations(graphFetch, context, [
      { kind: "grant-app-role", permission: mailSend },
    ]);

    const post = calls.find((c) => c.method === "POST")!;
    expect(post.endpoint).toBe(`/servicePrincipals/${CLIENT_SP_ID}/appRoleAssignments`);
    expect(post.body).toEqual({
      principalId: CLIENT_SP_ID,
      resourceId: GRAPH_SP_ID,
      appRoleId: "role-mail-send",
    });
  });
});

describe("revoke-app-role", () => {
  it("treats an already-deleted assignment as the outcome asked for", async () => {
    const { graphFetch } = fakeGraph([
      {
        match: "/appRoleAssignments/a1",
        method: "DELETE",
        throws: new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "" } }),
      },
    ]);

    const results = await applyPermissionOperations(graphFetch, context, [
      { kind: "revoke-app-role", permission: mailSend, assignmentId: "a1" },
    ]);

    expect(results[0].outcome).toBe("skipped");
    expect(results[0].skipReason).toBe("Was already revoked.");
  });
});

describe("plan execution", () => {
  it("stops after a failure rather than running dependent steps", async () => {
    // The operations are ordered by dependency: continuing past a failed
    // prerequisite produces a second, more confusing error.
    const { graphFetch, calls } = fakeGraph([
      {
        match: "requiredResourceAccess",
        throws: new GraphApiError(403, {
          error: { code: "Authorization_RequestDenied", message: "" },
        }),
      },
    ]);

    const results = await applyPermissionOperations(graphFetch, context, [
      { kind: "update-declaration", add: [mailSend], remove: [] },
      { kind: "grant-app-role", permission: mailSend },
    ]);

    expect(results).toHaveLength(1);
    expect(results[0].outcome).toBe("failed");
    // The consent-specific message, not the shared map's circular advice.
    expect(results[0].errorMessage).toContain("directory role");
    expect(calls.some((c) => c.endpoint.includes("appRoleAssignments"))).toBe(false);
  });

  it("skips grants when no service principal exists to hold them", async () => {
    const { graphFetch } = fakeGraph([]);

    const results = await applyPermissionOperations(
      graphFetch,
      { ...context, servicePrincipalId: null },
      [{ kind: "grant-app-role", permission: mailSend }],
    );

    expect(results[0].outcome).toBe("skipped");
    expect(results[0].skipReason).toContain("No enterprise application");
  });

  it("uses the service principal created earlier in the same run", async () => {
    // create-service-principal fills in an id the later operations need.
    const { graphFetch, calls } = fakeGraph([
      { match: "/servicePrincipals", method: "POST", body: { id: "brand-new-sp" } },
      { match: "/appRoleAssignments", body: { value: [] } },
    ]);

    await applyPermissionOperations(
      graphFetch,
      { ...context, servicePrincipalId: null },
      [
        { kind: "create-service-principal", appId: "client-app-id" },
        { kind: "grant-app-role", permission: mailSend },
      ],
    );

    const post = calls.find(
      (c) => c.method === "POST" && c.endpoint.includes("brand-new-sp/appRoleAssignments"),
    )!;
    expect(post.body).toMatchObject({ principalId: "brand-new-sp" });
  });

  it("does not mutate the caller's context when a run fails", async () => {
    const caller = { ...context, servicePrincipalId: null };
    const { graphFetch } = fakeGraph([
      { match: "/servicePrincipals", method: "POST", body: { id: "brand-new-sp" } },
    ]);

    await applyPermissionOperations(graphFetch, caller, [
      { kind: "create-service-principal", appId: "client-app-id" },
    ]);

    expect(caller.servicePrincipalId).toBeNull();
  });
});
