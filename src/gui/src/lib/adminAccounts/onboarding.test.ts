/**
 * Characterization tests for the onboarding re-send.
 *
 * Two things here are worth pinning without a tenant. The ownership gate is
 * the security promise of the feature: a matching UPN does not prove the admin
 * account belongs to the selected Office user, and a gate that silently stops
 * matching would mail a working Temporary Access Pass for somebody else's
 * privileged account to the wrong mailbox. And the delete-before-issue order
 * is what makes the re-send work at all — Entra allows exactly one pass per
 * user, so a POST without the DELETE answers 400.
 *
 * Asserted is the REQUEST SEQUENCE, because that is the contract with Graph.
 *
 * The account is found by the local part of its sign-in name on every domain,
 * so the re-send acts on the one account found, and refuses to pick when
 * there are several.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { resendAdminOnboarding } from "@/lib/adminAccounts/onboarding";
import { GraphApiError } from "@/lib/errors";
import { adminFetch } from "@/lib/adminApi";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

vi.mock("@/lib/adminApi", () => ({ adminFetch: vi.fn() }));

const ADMIN_ID = "admin-object-id";
const ADMIN_UPN = "max.mustermann_admin@contoso.onmicrosoft.com";
const OWNER_ID = "office-user-id";

interface RecordedCall {
  endpoint: string;
  method: string;
  body: unknown;
}

/** A GraphFetch answering from a substring lookup table, recording every call. */
function fakeGraph(
  routes: { match: string; method?: string; body?: unknown; throws?: unknown }[],
) {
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
    return new Response(JSON.stringify(route?.body ?? {}), { status: 200 });
  };
  return { graphFetch, calls };
}

const ACCOUNT = {
  id: ADMIN_ID,
  userPrincipalName: ADMIN_UPN,
  accountEnabled: true,
};

/** Route table for a healthy account owned by OWNER_ID, with `taps` in place.
 *  The local-part lookup answers `accounts`. */
function routesFor(
  taps: Array<{ id: string }>,
  owner: unknown = { id: OWNER_ID, displayName: "Max Mustermann" },
  accounts: unknown[] = [ACCOUNT],
) {
  return [
    { match: "/manager", body: owner },
    { match: "temporaryAccessPassMethods", method: "DELETE", body: {} },
    { match: "temporaryAccessPassMethods", method: "POST", body: { temporaryAccessPass: "TAP-VALUE" } },
    { match: "temporaryAccessPassMethods", body: { value: taps } },
    { match: "/users?", body: { value: accounts } },
  ];
}

const LOOKUP = `GET /users?$filter=${encodeURIComponent(
  "startsWith(userPrincipalName,'max.mustermann_admin@')",
)}&$select=id,userPrincipalName,accountEnabled`;

const payload = {
  upnLocal: "max.mustermann_admin",
  managerId: OWNER_ID,
  managerDisplayName: "Max Mustermann",
  recipientEmail: "max.mustermann@contoso.com",
};

function deps(graphFetch: GraphFetch) {
  return {
    graphFetch,
    tapLifetimeMinutes: 480,
    backendAuthMode: "delegated" as const,
    getMailToken: async () => "mail-token",
  };
}

beforeEach(() => {
  vi.mocked(adminFetch).mockReset();
  vi.mocked(adminFetch).mockResolvedValue(
    new Response(JSON.stringify({ success: true }), { status: 200 }),
  );
});

describe("resendAdminOnboarding", () => {
  it("revokes the existing pass before issuing a new one, then mails it", async () => {
    const { graphFetch, calls } = fakeGraph(routesFor([{ id: "tap-1" }]));

    const result = await resendAdminOnboarding(deps(graphFetch), payload);

    expect(calls.map((c) => `${c.method} ${c.endpoint}`)).toEqual([
      LOOKUP,
      `GET /users/${ADMIN_ID}/manager?$select=id,displayName`,
      `GET /users/${ADMIN_ID}/authentication/temporaryAccessPassMethods`,
      `DELETE /users/${ADMIN_ID}/authentication/temporaryAccessPassMethods/tap-1`,
      `POST /users/${ADMIN_ID}/authentication/temporaryAccessPassMethods`,
    ]);
    // Single-use is the whole point of the re-send — a multi-use pass would
    // remove the reason this feature exists.
    expect(calls[4].body).toEqual({ lifetimeInMinutes: 480, isUsableOnce: true });

    const [, init] = vi.mocked(adminFetch).mock.calls[0];
    expect(JSON.parse(init?.body as string)).toMatchObject({
      to: "max.mustermann@contoso.com",
      adminUpn: ADMIN_UPN,
      tapValue: "TAP-VALUE",
      tapValidHours: 8,
    });
    // Delegated mode: without the forwarded Mail.Send token the backend 401s.
    expect(
      (init?.headers as Record<string, string>).Authorization,
    ).toBe("Bearer mail-token");

    expect(result.revokedExistingTap).toBe(true);
  });

  it("issues a pass when the account has none, without a DELETE", async () => {
    const { graphFetch, calls } = fakeGraph(routesFor([]));

    const result = await resendAdminOnboarding(deps(graphFetch), payload);

    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(calls.some((c) => c.method === "POST")).toBe(true);
    expect(result.revokedExistingTap).toBe(false);
  });

  it("refuses when the account belongs to a different Office user", async () => {
    const { graphFetch, calls } = fakeGraph(
      routesFor([{ id: "tap-1" }], { id: "somebody-else", displayName: "Erika Musterfrau" }),
    );

    await expect(
      resendAdminOnboarding(deps(graphFetch), payload),
    ).rejects.toThrow(/belongs to Erika Musterfrau/);

    // Nothing may have happened: no pass revoked, none issued, no mail.
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(
      calls.some((c) => c.endpoint.includes("temporaryAccessPassMethods")),
    ).toBe(false);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("refuses when the account has no manager at all", async () => {
    const { graphFetch, calls } = fakeGraph([
      {
        match: "/manager",
        throws: new GraphApiError(404, {
          error: { code: "Request_ResourceNotFound", message: "" },
        }),
      },
      ...routesFor([{ id: "tap-1" }]).slice(1),
    ]);

    await expect(
      resendAdminOnboarding(deps(graphFetch), payload),
    ).rejects.toThrow(/no Office user set as its manager/);

    expect(
      calls.some((c) => c.endpoint.includes("temporaryAccessPassMethods")),
    ).toBe(false);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("refuses when the account is disabled", async () => {
    const { graphFetch } = fakeGraph([
      { match: "/manager", body: { id: OWNER_ID, displayName: "Max Mustermann" } },
      { match: "/users?", body: { value: [{ ...ACCOUNT, accountEnabled: false }] } },
    ]);

    await expect(
      resendAdminOnboarding(deps(graphFetch), payload),
    ).rejects.toThrow(/is disabled/);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("says the old pass is already gone when the mail fails", async () => {
    const { graphFetch } = fakeGraph(routesFor([{ id: "tap-1" }]));
    vi.mocked(adminFetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "Mailbox not found" }), { status: 500 }),
    );

    await expect(
      resendAdminOnboarding(deps(graphFetch), payload),
    ).rejects.toThrow(/previous pass is no longer valid/);
  });

  it("acts on the account found, whatever its domain", async () => {
    const { graphFetch, calls } = fakeGraph(routesFor([]));

    const result = await resendAdminOnboarding(deps(graphFetch), payload);

    expect(calls[0].endpoint).toBe(LOOKUP.slice("GET ".length));
    expect(result.adminUpn).toBe(ADMIN_UPN);
    const [, init] = vi.mocked(adminFetch).mock.calls[0];
    expect(JSON.parse(init?.body as string)).toMatchObject({ adminUpn: ADMIN_UPN });
  });

  it("refuses when no account carries the name", async () => {
    const { graphFetch, calls } = fakeGraph(routesFor([{ id: "tap-1" }], undefined, []));

    await expect(
      resendAdminOnboarding(deps(graphFetch), payload),
    ).rejects.toThrow(/No account named max\.mustermann_admin exists/);
    expect(calls.map((c) => `${c.method} ${c.endpoint}`)).toEqual([LOOKUP]);
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("refuses to pick one of several matches and names them all", async () => {
    const moved = { ...ACCOUNT, id: "other-id", userPrincipalName: "max.mustermann_admin@contoso.com" };
    const { graphFetch, calls } = fakeGraph(
      routesFor([{ id: "tap-1" }], undefined, [ACCOUNT, moved]),
    );

    await expect(
      resendAdminOnboarding(deps(graphFetch), payload),
    ).rejects.toThrow(`${ADMIN_UPN}, max.mustermann_admin@contoso.com`);
    // Nothing beyond the lookup: no owner read, no pass revoked or issued.
    expect(calls.map((c) => `${c.method} ${c.endpoint}`)).toEqual([LOOKUP]);
    expect(adminFetch).not.toHaveBeenCalled();
  });
});
