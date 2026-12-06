import { describe, it, expect } from "vitest";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { GraphApiError } from "@/lib/errors";
import { fetchAdminSignInMethods, refusalOf } from "@/hooks/useAdminSignInMethods";

/** A $batch endpoint answering each sub-request by the user id in its URL. */
function batchTenant(answer: (id: string) => { status: number; body: unknown; headers?: Record<string, string> }): { fetch: GraphFetchFn; urls: string[] } {
  const urls: string[] = [];
  const fetch: GraphFetchFn = async (_url, options) => {
    const { requests } = JSON.parse(String(options?.body)) as { requests: { id: string; url: string }[] };
    urls.push(...requests.map((r) => r.url));
    const responses = requests.map((r) => ({ id: r.id, ...answer(r.url.split("/")[2]) }));
    return new Response(JSON.stringify({ responses }), { status: 200 });
  };
  return { fetch, urls };
}

describe("fetchAdminSignInMethods (spec admin-passkey-read, decisions 1, 4, 41)", () => {
  it("reads /authentication/methods per account and keeps each account's own outcome", async () => {
    const methods = [{ "@odata.type": "#microsoft.graph.passwordAuthenticationMethod" }];
    const statuses: Record<string, { status: number; body: unknown; headers?: Record<string, string> }> = {
      ok: { status: 200, body: { value: methods } },
      paged: { status: 200, body: { value: methods, "@odata.nextLink": "https://graph/next" } },
      refused: { status: 403, body: { error: { code: "Authorization_RequestDenied" } } },
      // A Retry-After above graphBatch's longest wait is not sat out: the account comes back throttled at once
      throttled: { status: 429, body: null, headers: { "Retry-After": "120" } },
      gone: { status: 404, body: null },
      broken: { status: 500, body: null },
    };
    const { fetch, urls } = batchTenant((id) => statuses[id]);
    const byId = await fetchAdminSignInMethods(fetch, Object.keys(statuses));
    expect(urls).toContain("/users/ok/authentication/methods");
    expect(byId.get("ok")).toEqual({ state: "read", methods });
    expect(byId.get("paged")).toEqual({ state: "unknown", reason: "Only part of the methods was returned. Try again." });
    expect(byId.get("refused")).toEqual({
      state: "unknown",
      reason: "Needs Global Reader, Privileged Authentication Administrator or Global Administrator.",
      refused: true,
    });
    expect(byId.get("throttled")).toEqual({ state: "unknown", reason: "Microsoft throttled the read. Try again." });
    expect(byId.get("gone")).toEqual({ state: "unknown", reason: "The account no longer exists." });
    expect(byId.get("broken")).toEqual({ state: "unknown", reason: "Could not be read (HTTP 500). Try again." });
  });

  it("throws when every account is refused, which names the roles", async () => {
    const { fetch } = batchTenant(() => ({ status: 403, body: { error: { code: "Authorization_RequestDenied" } } }));
    const error = await fetchAdminSignInMethods(fetch, ["a", "b"]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GraphApiError);
    expect(refusalOf(error)).toBe("Global Reader, Privileged Authentication Administrator or Global Administrator");
  });
});

describe("refusalOf (decision 11)", () => {
  it("names the permission when a silent read needs consent, and nothing for other failures", () => {
    expect(refusalOf(new InteractionRequiredAuthError("consent_required"))).toBe(
      "the permission UserAuthenticationMethod.Read.All (admin consent)"
    );
    expect(refusalOf(new GraphApiError(500, null))).toBeNull();
    expect(refusalOf(new Error("network"))).toBeNull();
  });
});
