import { describe, expect, it } from "vitest";
import { plansHoldLicense, verifyPosture } from "@/lib/baselines/verifyPosture";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { fixConsequence } from "@/lib/baselines/knownPropertyValues";
import { applyOverridesToPosture, type PostureOverrides } from "@/lib/baselines/postureOverrides";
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

/** Verify one posture (with optional overrides) over a fake Graph and return the result of one endpoint. */
async function verifyOne(categoryId: string, postureId: string, endpoint: string, answer: (endpoint: string) => unknown, overrides?: PostureOverrides) {
  const cat = CATEGORY_BY_ID[categoryId];
  const { graphFetch, calls } = recording(answer);
  const result = await verifyPosture(graphFetch, cat, applyOverridesToPosture(cat.postures.find((x) => x.id === postureId)!, overrides));
  // User consent shares the authorization policy's endpoint; it is not what these tests look for.
  const resource = result.resources.find((r) => r.resource.graphEndpoint === endpoint && r.resource.comparison !== "user-consent")!;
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

describe("verifyPosture — group settings", () => {
  const ENDPOINT = "/groupSettings";
  const PASSWORD_RULES = "5cf42378-d67d-4f36-ba46-e8b86229381d";
  const GROUP_UNIFIED = "62375ab9-6b52-47ed-826b-58e47e0e304b";
  const BANNED = "contoso-secret-word";
  const licensed = { value: [{ assignedPlans: [{ servicePlanId: "41781fb2-bc02-4b7c-bd55-b576c07bb09d", capabilityStatus: "Enabled" }] }] };
  /** One settings object as Graph returns it: every value a string, the banned list beside the rest. */
  const object = (templateId: string, values: Record<string, unknown>) => ({
    id: "11111111-1111-4111-8111-111111111111",
    templateId,
    values: Object.entries({ BannedPasswordList: BANNED, ...values }).map(([name, value]) => ({ name, value })),
  });
  const verify = (categoryId: string, postureId: string, body: unknown, organization: unknown = licensed, overrides?: PostureOverrides) =>
    verifyOne(categoryId, postureId, ENDPOINT, (e) => (e.startsWith("/organization") ? organization : e === ENDPOINT ? body : {}), overrides);

  describe.each(["phishing-resistant", "modern"])("password protection (%s)", (postureId) => {
    const lockout = (threshold: unknown, seconds: unknown) => ({
      value: [object(GROUP_UNIFIED, {}), object(PASSWORD_RULES.toUpperCase(), { LockoutThreshold: threshold, LockoutDurationInSeconds: seconds })],
    });
    const check = (body: unknown, overrides?: PostureOverrides) => verify("auth-methods", postureId, body, licensed, overrides);

    it.each([
      ["Microsoft's defaults", "10", "60"],
      ["stricter values, compared as numbers", "9", "120"],
    ])("matches %s", async (_label, threshold, seconds) => {
      const { resource } = await check(lockout(threshold, seconds));
      expect(resource.status).toBe("matches");
      expect(resource.actual).toEqual({ LockoutThreshold: Number(threshold), LockoutDurationInSeconds: Number(seconds) });
    });

    it("drifts per weaker value, with the live value as a number", async () => {
      const { resource } = await check(lockout("50", "5"));
      expect(drifted(resource)).toEqual([["LockoutThreshold", 50], ["LockoutDurationInSeconds", 5]]);
    });

    it("never reads a threshold of 0 or a value that is no number as compliant", async () => {
      const { resource } = await check(lockout("0", ""));
      expect(drifted(resource)).toEqual([["LockoutThreshold", 0], ["LockoutDurationInSeconds", ""]]);
      expect(resource.driftedProperties[1].note).toBe("Value cannot be evaluated.");
    });

    it("applies Microsoft's defaults while the tenant has no settings object", async () => {
      const { resource } = await check({ value: [] });
      expect(resource).toMatchObject({ status: "matches", actual: { LockoutThreshold: 10, LockoutDurationInSeconds: 60 } });
    });

    it("compares against an override, the defaults of an unset object included", async () => {
      const overrides = { [ENDPOINT]: { LockoutThreshold: 5 } };
      expect(drifted((await check({ value: [] }, overrides)).resource)).toEqual([["LockoutThreshold", 10]]);
      expect((await check(lockout("5", "60"), overrides)).resource.status).toBe("matches");
    });

    it("never reads an override that is no number as met", async () => {
      for (const value of [null, "", false]) {
        const { resource } = await check(lockout("10", "5"), { [ENDPOINT]: { LockoutDurationInSeconds: value } });
        expect(drifted(resource)).toEqual([["LockoutDurationInSeconds", 5]]);
        expect(resource.driftedProperties[0].note).toBe("Value cannot be evaluated.");
      }
    });

    it("keeps the banned password list out of the whole result, drifted, overridden or not", async () => {
      for (const body of [lockout("10", "60"), lockout("50", "5")]) {
        const { resource } = await check(body, { [ENDPOINT]: { BannedPasswordList: "" } });
        expect(JSON.stringify(resource)).not.toContain(BANNED);
        expect(Object.keys(resource.actual as object)).toEqual(["LockoutThreshold", "LockoutDurationInSeconds"]);
      }
    });

    it("never reports a setting it does not check as compliant when an override names one", async () => {
      const { resource } = await check(lockout("10", "60"), { [ENDPOINT]: { EnableBannedPasswordCheck: true } });
      expect(drifted(resource)).toEqual([["EnableBannedPasswordCheck", undefined]]);
      expect(resource.driftedProperties[0].note).toBe("IDemFlow does not check this setting.");
    });
  });

  describe.each(["balanced", "closed"])("guests as group owners (%s)", (postureId) => {
    const owners = (value: string) => ({ value: [object(GROUP_UNIFIED, { AllowGuestsToBeGroupOwner: value })] });
    const check = (body: unknown, overrides?: PostureOverrides) => verify("external-collab", postureId, body, licensed, overrides);

    it("matches when off, in either spelling, and while the tenant has no settings object", async () => {
      for (const body of [owners("false"), owners("False"), { value: [] }]) {
        expect((await check(body)).resource).toMatchObject({ status: "matches", actual: { AllowGuestsToBeGroupOwner: false } });
      }
    });

    it("drifts when guests can own groups; an override may allow it, and off stays compliant", async () => {
      expect(drifted((await check(owners("True"))).resource)).toEqual([["AllowGuestsToBeGroupOwner", true]]);
      const allowed = { [ENDPOINT]: { AllowGuestsToBeGroupOwner: true } };
      for (const value of ["true", "false"]) expect((await check(owners(value), allowed)).resource.status).toBe("matches");
    });
  });

  it.each([["auth-methods", "phishing-resistant"], ["external-collab", "balanced"]])(
    "%s: names the permission on a refused read, never drift or a match, and is verify-only",
    async (categoryId, postureId) => {
      const { resource } = await verify(categoryId, postureId, refused);
      expect(resource).toMatchObject({ status: "error", driftedProperties: [] });
      expect(resource.errorMessage).toContain("GroupSettings.Read.All");
      expect(resource.resource.writeScopes).toBeUndefined();
      // An answer without a list is a failed read too, not a tenant on Microsoft's defaults.
      expect((await verify(categoryId, postureId, {})).resource.status).toBe("error");
    },
  );

  it.each([["auth-methods", "modern"], ["external-collab", "closed"]])("%s: is not available without Entra ID P1, and is then not read", async (categoryId, postureId) => {
    const { resource, call } = await verify(categoryId, postureId, { value: [] }, { value: [{ assignedPlans: [] }] });
    expect(resource).toMatchObject({ status: "error", licenseRequired: "P1" });
    expect(call).toBeUndefined();
  });

  it("is the only /groupSettings resource of its posture, so overrides reach it", () => {
    for (const cat of Object.values(CATEGORY_BY_ID)) {
      for (const p of cat.postures) expect(p.resources.filter((r) => r.graphEndpoint === ENDPOINT).length, p.id).toBeLessThanOrEqual(1);
    }
  });
});
