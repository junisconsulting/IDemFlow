import { describe, it, expect, vi, beforeEach } from "vitest";
import type { GraphFetchFn } from "@/lib/graphHelpers";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

const { fetchCloudUsers, enrichUsers, fetchRoleHolders } = await import("@/hooks/useCloudUsers");
const { GraphApiError } = await import("@/lib/errors");

const base = {
  displayName: "A",
  userPrincipalName: "a@contoso.com",
  givenName: null,
  surname: null,
  accountEnabled: true,
  userType: "Member",
  createdDateTime: "2024-01-01T00:00:00Z",
  externalUserState: null,
  companyName: null,
  jobTitle: null,
  department: null,
  mail: null,
};
const page = (value: unknown[]) => new Response(JSON.stringify({ value }));
const SIGNED_IN = { lastSignInDateTime: "2026-10-25T08:00:00Z", lastNonInteractiveSignInDateTime: null };

/** A tenant answering the user list (with or without sign-in activity) and one deleted user. */
function tenant(refuseSignIn: boolean): GraphFetchFn {
  return vi.fn(async (url: string) => {
    if (url.startsWith("/directory/deletedItems")) {
      return page([{ ...base, id: "deleted", deletedDateTime: "2026-10-01T00:00:00Z" }]);
    }
    if (url.includes("signInActivity")) {
      if (refuseSignIn) {
        throw new GraphApiError(403, {
          error: {
            code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant",
            message: "Tenant is not a B2C tenant and doesn't have premium license",
          },
        });
      }
      return page([{ ...base, id: "never" }, { ...base, id: "active", signInActivity: SIGNED_IN }]);
    }
    return page([{ ...base, id: "never" }, { ...base, id: "active" }]);
  }) as unknown as GraphFetchFn;
}

// undefined = not read, null = read and none: an unread sign-in must never
// read as "never signed in" (src/gui/CLAUDE.md, "Unknown is never none").
describe("fetchCloudUsers sign-in activity", () => {
  beforeEach(() => toastError.mockClear());

  it("marks a read user without sign-in activity as never signed in (null)", async () => {
    const users = await fetchCloudUsers(tenant(false));
    const byId = new Map(users.map((u) => [u.id, u.signInActivity]));
    expect(byId.get("never")).toBeNull();
    expect(byId.get("active")).toEqual(SIGNED_IN);
    expect(byId.get("deleted")).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("lists every user with sign-in activity unknown when the read is refused, and says why", async () => {
    const users = await fetchCloudUsers(tenant(true));
    expect(users.map((u) => u.id).sort()).toEqual(["active", "deleted", "never"]);
    expect(users.every((u) => u.signInActivity === undefined)).toBe(true);
    expect(toastError).toHaveBeenCalledWith("License required", expect.objectContaining({ description: expect.stringContaining("P1 or P2") }));
  });
});

// The start page reads guest sponsors only (spec ui-refocus, decision 22).
describe("enrichUsers without managers", () => {
  /** A $batch answering the sponsors of "ok" and refusing those of "bad". */
  const batch = vi.fn(async (_url: string, init?: { body?: string }) => {
    const { requests } = JSON.parse(init?.body ?? "{}") as { requests: { id: string; url: string }[] };
    return new Response(
      JSON.stringify({
        responses: requests.map((r) =>
          r.id.startsWith("ok:")
            ? { id: r.id, status: 200, body: { value: [{ id: "s1", displayName: "Sponsor" }] } }
            : { id: r.id, status: 500, body: {} }
        ),
      })
    );
  }) as unknown as GraphFetchFn;

  it("reads no manager, leaves a read guest open for the Users list and settles an unreadable one", async () => {
    const patches = await enrichUsers(batch, ["ok", "bad"], () => true, false);
    const urls = (batch as unknown as ReturnType<typeof vi.fn>).mock.calls.flatMap(
      ([, init]) => (JSON.parse(init.body) as { requests: { url: string }[] }).requests.map((r) => r.url)
    );
    expect(urls.some((u) => u.includes("/manager"))).toBe(false);
    expect(patches.get("ok")).toEqual({ manager: undefined, sponsors: [{ id: "s1", displayName: "Sponsor" }], relationsSettled: undefined });
    expect(patches.get("bad")).toEqual({ manager: undefined, sponsors: undefined, relationsSettled: true });
  });
});

/**
 * A tenant answering the id-filtered user list (the synced holder "s"; "gone"
 * no longer exists) and, in `$batch`, no manager for anyone; with
 * `refuseSignIn`, a list read selecting signInActivity answers 403, as a
 * tenant without P1 does. Records every list URL.
 */
function holderTenant(refuseSignIn: boolean, urls: string[] = []): GraphFetchFn {
  return vi.fn(async (url: string, options?: { body?: string }) => {
    if (url.startsWith("/users?")) {
      urls.push(url);
      if (refuseSignIn && url.includes("signInActivity"))
        throw new GraphApiError(403, { error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant", message: "no premium" } });
      const ids = [...decodeURIComponent(url).matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((id) => id !== "gone");
      return page(ids.map((id) => ({ ...base, id, onPremisesSyncEnabled: true, ...(url.includes("signInActivity") ? { signInActivity: SIGNED_IN } : {}) })));
    }
    const { requests } = JSON.parse(options?.body ?? "{}") as { requests: { id: string }[] };
    return new Response(JSON.stringify({ responses: requests.map(({ id }) => ({ id, status: 404, body: {} })) }));
  }) as unknown as GraphFetchFn;
}

// admin-account-detection decision 18: synced role holders, read by id
describe("fetchRoleHolders", () => {
  beforeEach(() => toastError.mockClear());

  it("reads the holders with sign-in activity, marks them synced and leaves a deleted id out", async () => {
    const users = await fetchRoleHolders(holderTenant(false), ["s", "gone"]);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ id: "s", synced: true, signInActivity: SIGNED_IN, manager: null, relationsSettled: true });
  });

  it("reads again without sign-in activity when the tenant refuses it, leaving it unknown, never none", async () => {
    const users = await fetchRoleHolders(holderTenant(true), ["s"]);
    expect(users[0].signInActivity).toBeUndefined();
    expect(users[0].synced).toBe(true);
  });

  it("asks for 15 ids a request, so the throttled sign-in reads stay few", async () => {
    const urls: string[] = [];
    const ids = Array.from({ length: 31 }, (_, i) => `u${i}`);
    expect(await fetchRoleHolders(holderTenant(false, urls), ids)).toHaveLength(31);
    expect(urls).toHaveLength(3);
  });
});
