import { describe, expect, it } from "vitest";
import { plansHoldLicense, verifyPosture } from "@/lib/baselines/verifyPosture";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch, GraphFetchOptions } from "@/lib/graph/executeGraphFetch";

const category = CATEGORY_BY_ID["app-policies"];
const posture = category.postures.find((p) => p.id === category.defaultPostureId)!;

/** A fake Graph that records each call's options and answers by endpoint. */
function recording(answer: (endpoint: string) => unknown) {
  const calls: Array<{ endpoint: string; options?: GraphFetchOptions }> = [];
  const graphFetch: GraphFetch = async (endpoint, options) => {
    calls.push({ endpoint, options });
    const body = answer(endpoint);
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { graphFetch, calls };
}

describe("verifyPosture — Application Policies", () => {
  it("reads the default app management policy from beta and user consent from v1.0", async () => {
    const { graphFetch, calls } = recording(() => ({}));
    await verifyPosture(graphFetch, category, posture);
    const beta = Object.fromEntries(calls.map((c) => [c.endpoint, c.options?.beta]));
    expect(beta).toEqual({ "/policies/defaultAppManagementPolicy": true, "/policies/authorizationPolicy": undefined });
  });

  it("reports a 404 of the always-existing default policy as a failed read, not as missing", async () => {
    const notFound = new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "" } });
    const { graphFetch } = recording((e) => (e === "/policies/defaultAppManagementPolicy" ? notFound : {}));
    const result = await verifyPosture(graphFetch, category, posture);
    expect(result.resources.find((r) => r.resource.comparison === "app-management-policy")?.status).toBe("error");
  });
});

describe("verifyPosture — a resource that requires a licence", () => {
  const AUTH = CATEGORY_BY_ID["auth-methods"];
  const authPosture = AUTH.postures.find((x) => x.id === AUTH.defaultPostureId)!;
  const PASSWORD = "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Password";
  const P1 = "41781fb2-bc02-4b7c-bd55-b576c07bb09d";
  const P2 = "eec0eb4f-6444-4f95-aba0-50c24d67f998";
  const plans = (...p: Array<[string, string]>) => ({
    value: [{ assignedPlans: p.map(([servicePlanId, capabilityStatus]) => ({ servicePlanId, capabilityStatus })) }],
  });
  const password = (r: Awaited<ReturnType<typeof verifyPosture>>) =>
    r.resources.find((x) => x.resource.graphEndpoint === PASSWORD)!;

  it("reads and compares the setting when the tenant holds the licence", async () => {
    const { graphFetch, calls } = recording((e) =>
      e.startsWith("/organization") ? plans([P1, "Enabled"]) : { allowPasswordChangeAfterSecureSignIn: true },
    );
    const result = await verifyPosture(graphFetch, AUTH, authPosture);
    expect(password(result).status).toBe("matches");
    expect(calls.find((c) => c.endpoint.startsWith("/organization"))?.options?.scopes).toEqual(["Directory.Read.All"]);
  });

  it("does not read the setting without the licence and reports it as not available, not as an error", async () => {
    const { graphFetch, calls } = recording((e) =>
      e.startsWith("/organization") ? plans(["de377cbc-0019-4ec2-b77c-3f223947e102", "Enabled"]) : { state: "enabled" },
    );
    const result = await verifyPosture(graphFetch, AUTH, authPosture);
    expect(password(result)).toMatchObject({ status: "error", licenseRequired: "P1" });
    expect(calls.some((c) => c.endpoint === PASSWORD)).toBe(false);
    expect(result.errorCount).toBe(0);
  });

  it("reports a failed licence read as an ordinary read error, never as missing or not available", async () => {
    const notFound = new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "" } });
    const { graphFetch, calls } = recording((e) => (e.startsWith("/organization") ? notFound : {}));
    const result = await verifyPosture(graphFetch, AUTH, authPosture);
    expect(password(result).status).toBe("error");
    expect(password(result).licenseRequired).toBeUndefined();
    expect(calls.some((c) => c.endpoint === PASSWORD)).toBe(false);
    expect(result.errorCount).toBe(1);
  });

  it("reads an organization without assignedPlans as unread, never as a tenant without the licence", async () => {
    const { graphFetch } = recording((e) => (e.startsWith("/organization") ? { value: [{ assignedPlans: null }] } : {}));
    const result = await verifyPosture(graphFetch, AUTH, authPosture);
    expect(password(result).status).toBe("error");
    expect(password(result).licenseRequired).toBeUndefined();
  });

  it("counts Enabled and Warning plans, not Suspended ones; P2 needs the P2 plan", () => {
    expect(plansHoldLicense([{ servicePlanId: P1, capabilityStatus: "Warning" }], "P1")).toBe(true);
    expect(plansHoldLicense([{ servicePlanId: P2, capabilityStatus: "Enabled" }], "P1")).toBe(true);
    expect(plansHoldLicense([{ servicePlanId: P1, capabilityStatus: "Suspended" }], "P1")).toBe(false);
    expect(plansHoldLicense([{ servicePlanId: P1, capabilityStatus: "Enabled" }], "P2")).toBe(false);
    expect(plansHoldLicense([], "P1")).toBe(false);
  });
});
