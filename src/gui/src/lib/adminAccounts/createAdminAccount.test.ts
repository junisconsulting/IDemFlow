/**
 * Characterization tests for the group step of the admin-account create flow.
 *
 * Groups are optional and may be several. What must hold is the ORDER: every
 * membership is awaited before the Temporary Access Pass is issued, because a
 * TAP policy scoped to a group refuses the pass for an account that is not yet
 * a member. Asserted is the request sequence, the contract with Graph.
 *
 * The usage location is copied from the owning Office user, never hardcoded.
 *
 * The UPN is built on the configured account domain, and the existence guard
 * looks for the local part on EVERY domain, so a moved account is never
 * created a second time.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createAdminAccount, USER_CREATE_DENIED } from "@/lib/adminAccounts/createAdminAccount";
import { GraphApiError } from "@/lib/errors";
import { adminFetch } from "@/lib/adminApi";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { AdminAccountGroup } from "@/types/adminAccountUser";

vi.mock("@/lib/adminApi", () => ({ adminFetch: vi.fn() }));

const NEW_ID = "new-admin-id";
const OWNER_ID = "office-user-id";
const GROUP_A: AdminAccountGroup = { id: "group-a", displayName: "grp-persona-admin" };
const GROUP_B: AdminAccountGroup = { id: "group-b", displayName: "grp-app-tools" };

/** A GraphFetch for a healthy tenant, recording every call. The existence
 *  lookup answers `existing` (default: none, the name is free). Member adds
 *  for the ids in `failingGroupIds` answer 403. The owner answers with
 *  `ownerUsageLocation` (an Error makes that read fail); `createBody`
 *  captures the POST /users body. */
function fakeGraph(
  failingGroupIds: string[] = [],
  ownerUsageLocation: string | null | Error = "FR",
  existing: { id: string; userPrincipalName: string }[] = [],
) {
  const calls: string[] = [];
  let createBody: Record<string, unknown> | null = null;
  const graphFetch: GraphFetch = async (endpoint, options) => {
    const method = options?.method ?? "GET";
    calls.push(`${method} ${endpoint}`);
    const respond = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200 });

    if (method === "GET" && endpoint.startsWith(`/users/${OWNER_ID}?`)) {
      // Step 0b: the owning Office user's usage location.
      if (ownerUsageLocation instanceof Error) throw ownerUsageLocation;
      return respond({ usageLocation: ownerUsageLocation });
    }
    if (method === "GET" && endpoint.startsWith("/users?")) {
      // Step 0 existence guard: the accounts carrying the local part.
      return respond({ value: existing });
    }
    if (method === "POST" && endpoint === "/users") {
      createBody = JSON.parse(String(options?.body)) as Record<string, unknown>;
      return respond({ id: NEW_ID, displayName: "Max Mustermann_admin" });
    }
    if (endpoint.includes("/members/$ref")) {
      // Resolve a macrotask later and record completion, so an add that is
      // started but not awaited shows up as finishing AFTER the TAP call.
      await new Promise((resolve) => setTimeout(resolve, 0));
      calls.push(`done ${method} ${endpoint}`);
      if (failingGroupIds.some((id) => endpoint.includes(id))) {
        throw new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } });
      }
      return respond({});
    }
    if (endpoint.includes("temporaryAccessPassMethods")) {
      return respond({ temporaryAccessPass: "TAP-VALUE" });
    }
    return respond({});
  };
  return { graphFetch, calls, createBody: () => createBody };
}

/** Create-core dependencies for an admin-mode run in delegated mail mode,
 *  on a configured custom domain. */
function deps(graphFetch: GraphFetch, accountDomain = "fabrikam.com") {
  return {
    graphFetch,
    suffix: "_admin",
    externalPrefix: "",
    accountDomain,
    tapLifetimeMinutes: 480,
    backendAuthMode: "delegated" as const,
    getMailToken: async () => "mail-token",
  };
}

/** A valid single-create payload; only the group selection varies per test. */
function payload(groups: AdminAccountGroup[]) {
  return {
    givenName: "Max",
    surname: "Mustermann",
    managerId: OWNER_ID,
    managerDisplayName: "Max Mustermann",
    groups,
    recipientEmail: "max.mustermann@contoso.com",
    isExternal: false,
  };
}

// Recorded call lines: a member add as started, and as completed.
const memberAdd = (group: AdminAccountGroup) => `POST /groups/${group.id}/members/$ref`;
const memberAddDone = (group: AdminAccountGroup) => `done ${memberAdd(group)}`;
const TAP_POST = `POST /users/${NEW_ID}/authentication/temporaryAccessPassMethods`;

beforeEach(() => {
  vi.mocked(adminFetch).mockReset();
  vi.mocked(adminFetch).mockResolvedValue(
    new Response(JSON.stringify({ success: true }), { status: 200 }),
  );
});

describe("createAdminAccount — groups", () => {
  it("creates the account without any membership call when no group is given", async () => {
    const { graphFetch, calls } = fakeGraph();

    const result = await createAdminAccount(deps(graphFetch), payload([]));

    expect(calls.some((c) => c.includes("/members/$ref"))).toBe(false);
    expect(calls).toContain(TAP_POST);
    expect(result.mailSent).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("finishes every selected group add before the TAP is issued", async () => {
    const { graphFetch, calls } = fakeGraph();

    const result = await createAdminAccount(deps(graphFetch), payload([GROUP_A, GROUP_B]));

    const tapIndex = calls.indexOf(TAP_POST);
    // Anchor: without a TAP call the ordering assertions below prove nothing.
    expect(tapIndex).toBeGreaterThan(-1);
    for (const group of [GROUP_A, GROUP_B]) {
      expect(calls.indexOf(memberAddDone(group))).toBeGreaterThan(-1);
      expect(calls.indexOf(memberAddDone(group))).toBeLessThan(tapIndex);
    }
    expect(result.warnings).toEqual([]);
  });

  it("warns about a failing group and still adds the next one", async () => {
    const { graphFetch, calls } = fakeGraph([GROUP_A.id]);

    const result = await createAdminAccount(deps(graphFetch), payload([GROUP_A, GROUP_B]));

    expect(calls).toContain(memberAddDone(GROUP_B));
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain(GROUP_A.displayName);
    expect(result.tapIssued).toBe(true);
  });
});

describe("createAdminAccount — usage location", () => {
  it("copies the owning Office user's usage location into the new account", async () => {
    const { graphFetch, calls, createBody } = fakeGraph([], "FR");

    await createAdminAccount(deps(graphFetch), payload([]));

    expect(calls).toContain(`GET /users/${OWNER_ID}?$select=usageLocation`);
    expect(createBody()).toMatchObject({ usageLocation: "FR" });
  });

  it("leaves usageLocation out when the owner has none", async () => {
    const { graphFetch, createBody } = fakeGraph([], null);

    await createAdminAccount(deps(graphFetch), payload([]));

    // Anchor: without a captured body the absence below proves nothing.
    expect(createBody()).not.toBeNull();
    expect(createBody()).not.toHaveProperty("usageLocation");
  });

  it("still creates the account when the owner read fails", async () => {
    const { graphFetch, createBody } = fakeGraph(
      [],
      new GraphApiError(503, { error: { code: "ServiceUnavailable", message: "" } }),
    );

    const result = await createAdminAccount(deps(graphFetch), payload([]));

    expect(result.user.id).toBe(NEW_ID);
    expect(createBody()).not.toHaveProperty("usageLocation");
  });
});

describe("createAdminAccount — domain and existence", () => {
  const LOOKUP = `GET /users?$filter=${encodeURIComponent(
    "startsWith(userPrincipalName,'max.mustermann_admin@')",
  )}&$select=id,userPrincipalName,accountEnabled`;

  it("builds the UPN on the configured domain", async () => {
    const { graphFetch, createBody } = fakeGraph();

    await createAdminAccount(deps(graphFetch, "fabrikam.com"), payload([]));

    expect(createBody()).toMatchObject({
      userPrincipalName: "max.mustermann_admin@fabrikam.com",
      mailNickname: "max.mustermann_admin",
    });
  });

  it("looks for the local part on every domain, not the full UPN", async () => {
    const { graphFetch, calls } = fakeGraph();

    await createAdminAccount(deps(graphFetch), payload([]));

    expect(calls[0]).toBe(LOOKUP);
  });

  it("refuses and names every account found on any domain", async () => {
    const { graphFetch, calls } = fakeGraph([], "FR", [
      { id: "a", userPrincipalName: "max.mustermann_admin@contoso.onmicrosoft.com" },
      { id: "b", userPrincipalName: "max.mustermann_admin@contoso.com" },
    ]);

    await expect(createAdminAccount(deps(graphFetch), payload([]))).rejects.toThrow(
      "already exists as max.mustermann_admin@contoso.onmicrosoft.com, max.mustermann_admin@contoso.com",
    );
    expect(calls).toEqual([LOOKUP]);
  });

  it("fails closed without a resolved domain, before any Graph call", async () => {
    const { graphFetch, calls } = fakeGraph();

    await expect(createAdminAccount(deps(graphFetch, ""), payload([]))).rejects.toThrow(
      /no account was created/,
    );
    expect(calls).toEqual([]);
  });
});

describe("createAdminAccount — refused create", () => {
  /** A tenant that refuses POST /users with `error`; everything else as fakeGraph. */
  function refusingGraph(error: GraphApiError): GraphFetch {
    const { graphFetch } = fakeGraph();
    return async (endpoint, options) => {
      if (options?.method === "POST" && endpoint === "/users") throw error;
      return graphFetch(endpoint, options);
    };
  }

  it("names the missing directory right on a 403 Authorization_RequestDenied", async () => {
    const denied = new GraphApiError(403, {
      error: { code: "Authorization_RequestDenied", message: "Insufficient privileges to complete the operation." },
    });

    await expect(createAdminAccount(deps(refusingGraph(denied)), payload([]))).rejects.toThrow(
      USER_CREATE_DENIED,
    );
  });

  it("passes any other refusal through unchanged", async () => {
    const other = new GraphApiError(400, { error: { code: "Request_BadRequest", message: "bad" } });

    await expect(createAdminAccount(deps(refusingGraph(other)), payload([]))).rejects.toBe(other);
  });
});
