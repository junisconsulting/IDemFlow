import { describe, expect, it } from "vitest";
import { plansHoldLicense, verifyPosture } from "@/lib/baselines/verifyPosture";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { fixConsequence } from "@/lib/baselines/knownPropertyValues";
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
    expect(beta).toEqual({
      "/policies/defaultAppManagementPolicy": true,
      "/policies/authorizationPolicy": undefined,
      "/policies/adminConsentRequestPolicy": undefined,
    });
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
    expect(result.errorCount).toBe(authPosture.resources.filter((r) => r.requiresLicense).length);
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

/** Verify one posture over a fake Graph and return the result of one endpoint. */
async function verifyOne(categoryId: string, postureId: string, endpoint: string, answer: (endpoint: string) => unknown) {
  const cat = CATEGORY_BY_ID[categoryId];
  const { graphFetch, calls } = recording(answer);
  const result = await verifyPosture(graphFetch, cat, cat.postures.find((x) => x.id === postureId)!);
  // User consent shares the authorization policy's endpoint; it is the one with a comparison rule.
  const resource = result.resources.find((r) => r.resource.graphEndpoint === endpoint && !r.resource.comparison)!;
  return { resource, call: calls.find((c) => c.endpoint === endpoint) };
}
const refused = new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "" } });
const drifted = (r: { driftedProperties: Array<{ propertyName: string; currentValue: unknown }> }) =>
  r.driftedProperties.map((d) => [d.propertyName, d.currentValue]);

describe.each(["balanced", "hardened"])("verifyPosture — admin consent workflow (%s)", (postureId) => {
  const ENDPOINT = "/policies/adminConsentRequestPolicy";
  const verify = (body: unknown) => verifyOne("app-policies", postureId, ENDPOINT, (e) => (e === ENDPOINT ? body : {}));

  it("matches when the workflow, its mails and its reminders are on, whoever the reviewers are", async () => {
    const { resource } = await verify({ isEnabled: true, notifyReviewers: true, remindersEnabled: true, reviewers: [] });
    expect(resource.status).toBe("matches");
  });

  it("drifts per switch that is off", async () => {
    const { resource } = await verify({ isEnabled: false, notifyReviewers: true, remindersEnabled: false });
    expect(drifted(resource)).toEqual([["isEnabled", false], ["remindersEnabled", false]]);
  });

  it("reports a refused read as an error, never as drift, and is verify-only", async () => {
    const { resource } = await verify(refused);
    expect(resource).toMatchObject({ status: "error", driftedProperties: [] });
    expect(resource.resource.writeScopes).toBeUndefined();
  });
});

describe("verifyPosture — consent to risky apps and password reset for administrators", () => {
  const ENDPOINT = "/policies/authorizationPolicy";
  const AUTHZ = CATEGORY_BY_ID["tenant-authz"];
  const live = (postureId: string, changes: Record<string, unknown>) => ({
    ...AUTHZ.postures.find((x) => x.id === postureId)!.resources[0].desired,
    ...changes,
  });
  const verify = (postureId: string, body: unknown) => verifyOne("tenant-authz", postureId, ENDPOINT, () => body);

  it.each(["hardened", "balanced"])("%s: reads null as Microsoft's default false and keeps the live body as Graph sent it", async (postureId) => {
    const { resource } = await verify(postureId, live(postureId, { allowUserConsentForRiskyApps: null }));
    expect(resource.status).toBe("matches");
    expect(resource.actual).toHaveProperty("allowUserConsentForRiskyApps", null);
  });

  it.each(["hardened", "balanced"])("%s: drifts when users may consent to risky apps", async (postureId) => {
    const { resource } = await verify(postureId, live(postureId, { allowUserConsentForRiskyApps: true }));
    expect(drifted(resource)).toEqual([["allowUserConsentForRiskyApps", true]]);
  });

  it("drifts when Graph no longer returns the property, so a removed property never reads as in sync", async () => {
    const { resource } = await verify("hardened", live("hardened", { allowUserConsentForRiskyApps: undefined }));
    expect(drifted(resource)).toEqual([["allowUserConsentForRiskyApps", undefined]]);
  });

  it("does not read null of any other property as its default", async () => {
    const { resource } = await verify("hardened", live("hardened", { allowedToUseSSPR: null }));
    expect(drifted(resource)).toEqual([["allowedToUseSSPR", null]]);
  });

  it("checks password reset for administrators in Hardened only", async () => {
    const hardened = await verify("hardened", live("hardened", { allowedToUseSSPR: true }));
    expect(drifted(hardened.resource)).toEqual([["allowedToUseSSPR", true]]);
    // Fix and Fix all must say what administrators lose; switching it back on costs nothing.
    const [drift] = hardened.resource.driftedProperties;
    expect(fixConsequence(drift.propertyName, drift.desiredValue)).toContain("Another administrator must reset it.");
    expect(fixConsequence(drift.propertyName, true)).toBeNull();
    const balanced = await verify("balanced", live("balanced", { allowedToUseSSPR: true }));
    expect(balanced.resource.status).toBe("matches");
  });

  it("reports a refused read as an error, never as drift", async () => {
    const { resource } = await verify("hardened", refused);
    expect(resource).toMatchObject({ status: "error", driftedProperties: [] });
  });
});

describe.each(["phishing-resistant", "modern"])("verifyPosture — report suspicious activity (%s)", (postureId) => {
  const ENDPOINT = "/policies/authenticationMethodsPolicy";
  const licensed = { value: [{ assignedPlans: [{ servicePlanId: "41781fb2-bc02-4b7c-bd55-b576c07bb09d", capabilityStatus: "Enabled" }] }] };
  const verify = (body: unknown, organization: unknown = licensed) =>
    verifyOne("auth-methods", postureId, ENDPOINT, (e) =>
      e.startsWith("/organization") ? organization : e === ENDPOINT ? body : {},
    );
  const settings = (state: string, id = "all_users") => ({
    reportSuspiciousActivitySettings: { state, voiceReportingCode: 0, includeTarget: { id, targetType: "group" } },
  });

  it("matches when enabled for all users, read from beta", async () => {
    const { resource, call } = await verify(settings("enabled"));
    expect(resource.status).toBe("matches");
    expect(call?.options?.beta).toBe(true);
  });

  it("counts Microsoft's default as drift, because it means disabled", async () => {
    const { resource } = await verify(settings("default"));
    expect(drifted(resource)).toEqual([["reportSuspiciousActivitySettings.state", "default"]]);
  });

  it("drifts when only one group may report", async () => {
    const { resource } = await verify(settings("enabled", "33333333-3333-4333-8333-333333333333"));
    expect(drifted(resource).map(([name]) => name)).toEqual(["reportSuspiciousActivitySettings.includeTarget.id"]);
  });

  it("drifts when beta no longer returns the setting, never in sync", async () => {
    const { resource } = await verify({ id: "authenticationMethodsPolicy" });
    expect(resource.status).toBe("drifts");
  });

  it("reports a refused read as an error, never as drift, and is verify-only", async () => {
    const { resource } = await verify(refused);
    expect(resource).toMatchObject({ status: "error", driftedProperties: [] });
    expect(resource.licenseRequired).toBeUndefined();
    expect(resource.resource.writeScopes).toBeUndefined();
  });

  it("is not available without Entra ID P1", async () => {
    const { resource, call } = await verify(settings("default"), { value: [{ assignedPlans: [] }] });
    expect(resource).toMatchObject({ status: "error", licenseRequired: "P1", driftedProperties: [] });
    expect(call).toBeUndefined();
  });
});
