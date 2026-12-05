import { describe, it, expect, vi } from "vitest";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { GraphApiError } from "@/lib/errors";
import { fetchAdminAuthMethods, refusalOf, registrationUrl } from "@/hooks/useAdminAuthMethods";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A $batch endpoint answering every sub-request with `answer(url)`. */
function batch(answer: (url: string) => { status: number; body: unknown }): GraphFetchFn {
  return vi.fn(async (_url: string, options?: { body?: string }) => {
    const { requests } = JSON.parse(options!.body!) as { requests: { id: string; url: string }[] };
    return json({ responses: requests.map(({ id, url }) => ({ id, ...answer(url) })) });
  }) as unknown as GraphFetchFn;
}

describe("registrationUrl", () => {
  it("filters by UPN with eq, the quote doubled and the value URL-encoded", () => {
    expect(registrationUrl("o'brien_eadm@contoso.com")).toBe(
      "/reports/authenticationMethods/userRegistrationDetails?$filter=userPrincipalName eq 'o''brien_eadm%40contoso.com'"
    );
  });
});

describe("fetchAdminAuthMethods", () => {
  it("returns each account's registered methods, and no row for an account the report does not hold", async () => {
    const fetch = batch((url) =>
      url.includes("ada_eadm")
        ? { status: 200, body: { value: [{ userPrincipalName: "ada_eadm@contoso.com", methodsRegistered: ["passKeyDeviceBound"] }] } }
        : { status: 200, body: { value: [] } }
    );
    expect(await fetchAdminAuthMethods(fetch, ["ada_eadm@contoso.com", "bob_eadm@contoso.com"])).toEqual([
      { userPrincipalName: "ada_eadm@contoso.com", methodsRegistered: ["passKeyDeviceBound"] },
    ]);
  });

  it("throws the refusal when every account answers 403, which names the missing role", async () => {
    const refused = { error: { code: "Authentication_RequestFromUnsupportedUserRole", message: "User is not in the allowed roles" } };
    const fetch = batch(() => ({ status: 403, body: refused }));
    const error = await fetchAdminAuthMethods(fetch, ["ada_eadm@contoso.com"]).catch((e: unknown) => e);
    expect(refusalOf(error)).toBe("Reports Reader, Security Reader, Security Administrator or Global Reader");
  });
});

describe("refusalOf", () => {
  it("names the licence for a tenant without Entra ID P1/P2, and nothing for another failure", () => {
    const licence = new GraphApiError(403, {
      error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant", message: "x" },
    });
    expect(refusalOf(licence)).toBe("Microsoft Entra ID P1 or P2");
    expect(refusalOf(new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "x" } }))).toBeNull();
    expect(refusalOf(new Error("x"))).toBeNull();
  });
});
