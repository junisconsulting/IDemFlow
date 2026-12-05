/**
 * Integration: the API-permission WRITE path against the real DEV tenant.
 *
 * ⚠ THIS SUITE WRITES. It creates a throwaway app registration, gives its
 * service principal real permissions, and deletes everything again in
 * `afterAll`. Every other integration suite here is read-only or dry-run; this
 * one is not, which is why it exists only to settle assumptions that cannot be
 * settled any other way and why the fixture is deleted even on failure.
 *
 * Why the risk is acceptable: the fixture app registration is created with NO
 * credentials, so nothing can ever authenticate as it — the grants it receives
 * are inert for their whole lifetime. `zz-inttest-` prefixes let the sweeper
 * (`npm run test:integration:cleanup`) collect anything an aborted run leaves.
 *
 * What it pins — the assumptions src/lib/apps/apiPermissions.ts and
 * hooks/useApiPermissionActions.ts are built on. If Microsoft changes any of
 * them, a red test says so before an admin loses permissions:
 *
 *   1. PATCH /applications REPLACES requiredResourceAccess wholesale.
 *   2. Entra permits only ONE AllPrincipals grant per (client, resource).
 *   3. A duplicate appRoleAssignment is rejected, not silently duplicated.
 *   4. POST /servicePrincipals for an app that already has one is rejected.
 *
 * Deliberately NOT pinned: whether PATCH accepts `scope: ""`. The engine never
 * sends one — it deletes the grant instead — so Graph's behaviour there cannot
 * affect us. Removing the dependency beats testing it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { buildRequiredResourceAccess } from "@/lib/apps/apiPermissions";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { GraphRequiredResourceAccess, PermissionRef } from "@/types/apiPermission";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";

/** Microsoft Graph's own well-known permission ids — stable across tenants. */
const USER_READ_ALL_ROLE = "df021288-bdef-4463-88db-98f22de89214"; // User.Read.All (application)
const GROUP_READ_ALL_ROLE = "5b567255-7703-4780-807c-7be8301ae99b"; // Group.Read.All (application)
// Delegated grants carry permission NAMES, not ids — that asymmetry with
// requiredResourceAccess is why the merge resolves them by name.

const runId = Date.now().toString(36);
const fixtureName = `zz-inttest-apiperms-${runId}`;

let graphFetch: GraphFetch;
let appObjectId: string | null = null;
let appClientId: string | null = null;
let servicePrincipalId: string | null = null;
/** Resolved once: Microsoft Graph's service principal in THIS tenant. */
let graphSpId: string | null = null;

/** Status of a request that is expected to fail; 0 when it unexpectedly succeeded. */
async function rejectionOf(
  url: string,
  init?: Parameters<GraphFetch>[1],
): Promise<{ status: number; code: string }> {
  try {
    await graphFetch(url, init);
    // 0 means Graph ACCEPTED the call. Every caller here asserts a rejection,
    // so this must be a value no rejection can produce.
    return { status: 0, code: "accepted" };
  } catch (err) {
    const e = err as { status?: number; body?: { error?: { code?: string } } | null };
    return {
      status: typeof e.status === "number" ? e.status : -1,
      code: e.body?.error?.code ?? "unknown",
    };
  }
}

/** Read the fixture's current declared permissions. */
async function readDeclaration(): Promise<GraphRequiredResourceAccess[]> {
  const res = await graphFetch(`/applications/${appObjectId}?$select=requiredResourceAccess`);
  const app = (await res.json()) as { requiredResourceAccess?: GraphRequiredResourceAccess[] };
  return app.requiredResourceAccess ?? [];
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());

  // Microsoft Graph's SP is the resource every assertion below grants against.
  const spRes = await graphFetch(
    `/servicePrincipals?$filter=appId eq '${GRAPH_APP_ID}'&$select=id&$top=1`,
  );
  graphSpId = ((await spRes.json()).value ?? [])[0]?.id ?? null;

  // The fixture carries no credentials — nothing can authenticate as it.
  const createRes = await graphFetch("/applications", {
    method: "POST",
    body: JSON.stringify({ displayName: fixtureName, signInAudience: "AzureADMyOrg" }),
  });
  const created = (await createRes.json()) as { id: string; appId: string };
  appObjectId = created.id;
  appClientId = created.appId;
}, 120_000);

afterAll(async () => {
  // Always tear down, even after a failed assertion. Order matters: the
  // service principal is deleted first, because deleting the application can
  // take the SP with it and a second DELETE would then 404 noisily.
  if (servicePrincipalId) {
    await graphFetch(`/servicePrincipals/${servicePrincipalId}`, { method: "DELETE" }).catch(
      () => undefined,
    );
  }
  if (appObjectId) {
    await graphFetch(`/applications/${appObjectId}`, { method: "DELETE" }).catch(() => undefined);
  }
}, 120_000);

describe("requiredResourceAccess is replaced wholesale", () => {
  it("TRIPWIRE: PATCHing one permission DELETES the others", async () => {
    // The single most destructive assumption in the feature. If this ever
    // stops being true, buildRequiredResourceAccess is doing unnecessary work;
    // while it IS true, a PATCH built from anything but live state is data loss.
    await graphFetch(`/applications/${appObjectId}`, {
      method: "PATCH",
      body: JSON.stringify({
        requiredResourceAccess: [
          {
            resourceAppId: GRAPH_APP_ID,
            resourceAccess: [
              { id: USER_READ_ALL_ROLE, type: "Role" },
              { id: GROUP_READ_ALL_ROLE, type: "Role" },
            ],
          },
        ],
      }),
    });
    expect((await readDeclaration())[0].resourceAccess).toHaveLength(2);

    // Now send ONLY one of them, the way a naive implementation would.
    await graphFetch(`/applications/${appObjectId}`, {
      method: "PATCH",
      body: JSON.stringify({
        requiredResourceAccess: [
          { resourceAppId: GRAPH_APP_ID, resourceAccess: [{ id: USER_READ_ALL_ROLE, type: "Role" }] },
        ],
      }),
    });

    const after = await readDeclaration();
    expect(after[0].resourceAccess).toHaveLength(1);
    expect(after[0].resourceAccess[0].id).toBe(USER_READ_ALL_ROLE);
  });

  it("the app's own builder preserves what a naive PATCH destroys", async () => {
    // Same starting point as the tripwire above ends on: one declared
    // permission. Adding a second through buildRequiredResourceAccess must
    // keep both.
    const live = await readDeclaration();
    const addition: PermissionRef = {
      resourceAppId: GRAPH_APP_ID,
      resourceId: graphSpId,
      resourceDisplayName: "Microsoft Graph",
      permissionId: GROUP_READ_ALL_ROLE,
      name: "Group.Read.All",
      type: "Application",
    };

    await graphFetch(`/applications/${appObjectId}`, {
      method: "PATCH",
      body: JSON.stringify({
        requiredResourceAccess: buildRequiredResourceAccess(live, [addition], []),
      }),
    });

    const after = await readDeclaration();
    const ids = after[0].resourceAccess.map((a) => a.id).sort();
    expect(ids).toEqual([USER_READ_ALL_ROLE, GROUP_READ_ALL_ROLE].sort());
  });
});

describe("service principal creation", () => {
  it("creates the enterprise application for the fixture", async () => {
    const res = await graphFetch("/servicePrincipals", {
      method: "POST",
      body: JSON.stringify({ appId: appClientId }),
    });
    const sp = (await res.json()) as { id: string };
    expect(sp.id).toBeTruthy();
    servicePrincipalId = sp.id;
  });

  it("TRIPWIRE: a second service principal for the same app is rejected", async () => {
    // Why createServicePrincipal treats 409 as success and re-reads the id
    // rather than assuming its own POST won the race.
    const { status } = await rejectionOf("/servicePrincipals", {
      method: "POST",
      body: JSON.stringify({ appId: appClientId }),
    });
    expect(status).toBe(409);
  });
});

describe("application permissions (appRoleAssignments)", () => {
  let assignmentId: string | null = null;

  it("POST returns the assignment id that DELETE needs", async () => {
    // The list pages never selected `id`; without it a permission can be
    // shown but not revoked.
    const res = await graphFetch(`/servicePrincipals/${servicePrincipalId}/appRoleAssignments`, {
      method: "POST",
      body: JSON.stringify({
        principalId: servicePrincipalId,
        resourceId: graphSpId,
        appRoleId: USER_READ_ALL_ROLE,
      }),
    });
    const assignment = (await res.json()) as { id: string };
    expect(assignment.id).toBeTruthy();
    assignmentId = assignment.id;
  });

  it("TRIPWIRE: a duplicate assignment is rejected, not silently duplicated", async () => {
    // The engine pre-checks against live assignments rather than relying on
    // this. If Graph ever starts creating duplicates instead, the pre-check
    // becomes load-bearing rather than belt-and-braces.
    //
    // The STATUS is deliberately not pinned to one value. Duplicate service
    // principals answer 409, duplicate app role assignments answered 400 when
    // this was first run live (2026-09-01) — the codes differ per collection
    // and Microsoft may align them either way. What must not change is that
    // the duplicate is refused rather than created, so a 0 here (accepted) or
    // a 403 (a permission problem masquerading as a rejection) both fail.
    const { status, code } = await rejectionOf(
      `/servicePrincipals/${servicePrincipalId}/appRoleAssignments`,
      {
        method: "POST",
        body: JSON.stringify({
          principalId: servicePrincipalId,
          resourceId: graphSpId,
          appRoleId: USER_READ_ALL_ROLE,
        }),
      },
    );
    expect([400, 409]).toContain(status);
    expect(code).not.toBe("Authorization_RequestDenied");
  });

  it("DELETE by that id removes the assignment", async () => {
    await graphFetch(
      `/servicePrincipals/${servicePrincipalId}/appRoleAssignments/${assignmentId}`,
      { method: "DELETE" },
    );

    const res = await graphFetch(
      `/servicePrincipals/${servicePrincipalId}/appRoleAssignments?$select=id&$top=999`,
    );
    const remaining = ((await res.json()).value ?? []) as { id: string }[];
    expect(remaining.map((a) => a.id)).not.toContain(assignmentId);
  });
});

describe("delegated consent (oauth2PermissionGrants)", () => {
  let grantId: string | null = null;

  it("creates a tenant-wide grant with a space-separated scope string", async () => {
    const res = await graphFetch("/oauth2PermissionGrants", {
      method: "POST",
      body: JSON.stringify({
        clientId: servicePrincipalId,
        consentType: "AllPrincipals",
        principalId: null,
        resourceId: graphSpId,
        scope: "User.Read",
      }),
    });
    const grant = (await res.json()) as { id: string; scope: string };
    expect(grant.id).toBeTruthy();
    expect(grant.scope.trim()).toBe("User.Read");
    grantId = grant.id;
  });

  it("TRIPWIRE: a second AllPrincipals grant for the same resource is rejected", async () => {
    // Why granting delegated consent is a create-OR-patch branch and never a
    // plain create.
    const { status } = await rejectionOf("/oauth2PermissionGrants", {
      method: "POST",
      body: JSON.stringify({
        clientId: servicePrincipalId,
        consentType: "AllPrincipals",
        principalId: null,
        resourceId: graphSpId,
        scope: "Group.Read.All",
      }),
    });
    expect(status).toBeGreaterThanOrEqual(400);
  });

  it("PATCH merges additional scopes onto the existing grant", async () => {
    await graphFetch(`/oauth2PermissionGrants/${grantId}`, {
      method: "PATCH",
      body: JSON.stringify({ scope: "User.Read Group.Read.All" }),
    });

    const res = await graphFetch(`/oauth2PermissionGrants/${grantId}?$select=id,scope`);
    const grant = (await res.json()) as { scope: string };
    expect(grant.scope.trim().split(/\s+/).sort()).toEqual(["Group.Read.All", "User.Read"]);
  });

  it("DELETE removes the grant entirely", async () => {
    // What the engine does instead of PATCHing an empty scope.
    await graphFetch(`/oauth2PermissionGrants/${grantId}`, { method: "DELETE" });
    expect((await rejectionOf(`/oauth2PermissionGrants/${grantId}`)).status).toBe(404);
  });
});

describe("the sheet's read shape", () => {
  it("appRoleAssignments cannot be filtered by principalId — the per-principal nav is required", async () => {
    // Pinned in the Access Analyzer too; repeated here because this feature's
    // read depends on the same constraint. If Microsoft ever adds the filter,
    // both reads can be simplified.
    const { status } = await rejectionOf(
      `/servicePrincipals/${servicePrincipalId}/appRoleAssignments?$filter=principalId eq '${servicePrincipalId}'`,
    );
    expect(status).toBeGreaterThanOrEqual(400);
  });

  it("oauth2PermissionGrants filters by clientId, the SP object id", async () => {
    const res = await graphFetch(
      `/oauth2PermissionGrants?$filter=clientId eq '${servicePrincipalId}'&$top=999`,
    );
    expect(Array.isArray((await res.json()).value)).toBe(true);
  });
});
