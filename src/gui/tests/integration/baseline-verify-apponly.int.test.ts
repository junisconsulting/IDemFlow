/**
 * Integration: the baseline drift report's verify, APP-ONLY, against the
 * real DEV tenant.
 *
 * The scheduled report runs with the backend's own identity and exactly
 * five application permissions (Policy.Read.All, Policy.Read.AuthenticationMethod,
 * User.Read.All, RoleManagementPolicy.Read.Directory, GroupSettings.Read.All).
 * Microsoft Learn names them as least-privileged for every verify read
 * (not for /organization, which they answer anyway: see the tenant name
 * test) — this suite proves that holds for the real endpoints, including
 * the categories the delegated baseline suite cannot reach (auth methods).
 * Strictly read-only: verify never writes.
 *
 * Opt-in: skipped (visibly) unless IDEMFLOW_INT_APP_CLIENT_ID and
 * IDEMFLOW_INT_APP_CLIENT_SECRET are set — see appOnlyAuth.mjs.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { runHeadlessDriftCheck, type HeadlessDriftReport } from "@/lib/baselines/backendEntry";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { getTemplate } from "../../automation-templates.cjs";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken, getIntegrationConfig } from "./auth.mjs";
// @ts-expect-error — plain ESM module, see above.
import { getAppOnlyConfig, getAppOnlyToken } from "./appOnlyAuth.mjs";

const configured = getAppOnlyConfig() !== null;
if (!configured) {
  // Not silent: an unrun suite must not read as a passed one.
  process.stderr.write(
    "[baseline-verify-apponly] SKIPPED — set IDEMFLOW_INT_APP_CLIENT_ID and " +
      "IDEMFLOW_INT_APP_CLIENT_SECRET (dedicated DEV app registration with the " +
      "report's five application permissions) to run it.\n",
  );
}

describe.skipIf(!configured)("baseline drift report — app-only verify against the DEV tenant", () => {
  let report: HeadlessDriftReport;
  let premium: boolean;
  let grantedRoles: string[];
  let appOnly: ReturnType<typeof createNodeGraphFetch>;

  beforeAll(async () => {
    const delegated = createNodeGraphFetch(() => getToken());
    premium = await tenantHasEntraPremium(delegated);
    // Declare a real user as break-glass account: with none declared the
    // check stops at "missing" and User.Read.All is never exercised.
    const me = (await (await delegated("/me?$select=id")).json()) as { id: string };
    const { tenantId } = getIntegrationConfig();

    const token: string = await getAppOnlyToken();
    grantedRoles = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).roles ?? [];
    appOnly = createNodeGraphFetch(async () => token);
    report = await runHeadlessDriftCheck({
      token,
      tenantId,
      caConfig: { breakGlassUserIds: [me.id] },
      previousState: null,
    });
  });

  it("runs with exactly the template's application permissions — no more, no fewer", () => {
    // Without this a broader grant (Directory.Read.All, a *.ReadWrite.*)
    // would let every check below pass and prove nothing about the set
    // the setup documentation tells admins to grant.
    const required: string[] = getTemplate("baseline-drift-report").requiredPermissions;
    expect([...grantedRoles].sort(), "application permissions of the test app registration").toEqual(
      [...required].sort(),
    );
  });

  it("reads the tenant's name for the mail", () => {
    // Microsoft names Organization.Read.All as the least-privileged application
    // permission for /organization, yet the report's first four answer it (seen live
    // 2026-11-30). If this goes red, the template needs Organization.Read.All.
    expect(report.tenantName).toEqual(expect.any(String));
  });

  it("verifies every category with the five application permissions — no failed check", () => {
    expect(report.categories).toHaveLength(POSTURE_CATALOG.length);

    // PIM needs an Entra ID P2 licence on the tenant — without one the
    // refusal is a licence fact, not a permission gap.
    if (!premium) warnPremiumSkip("PIM tier compliance (app-only)");
    const failures = report.categories
      .filter((c) => premium || c.categoryId !== "pim-tier-compliance")
      .flatMap((c) =>
        c.errorMessage
          ? [`${c.categoryId}: ${c.errorMessage}`]
          : c.resources
              // A missing licence is "Not available", not a failed check (as in driftResult).
              .filter((r) => r.status === "error" && !r.licenseRequired)
              .map((r) => `${c.categoryId} / ${r.name}: ${r.message}`),
      );
    expect(failures, `failed checks:\n${failures.join("\n")}`).toEqual([]);
  });

  it("gets past the break-glass account lookup (User.Read.All on /users + transitiveMemberOf)", (ctx) => {
    const ca = report.categories.find((c) => c.categoryId === "conditional-access");
    const breakGlass = ca?.resources.find((r) => r.name === "Break-glass exclusion coverage");
    expect(breakGlass).toBeDefined();
    if (breakGlass!.status === "missing") {
      // The only way to "missing" with an account declared: the tenant has
      // no CA policies at all, so the lookup never ran.
      process.stderr.write(
        "[baseline-verify-apponly] break-glass lookup NOT exercised — the DEV tenant has no Conditional Access policies.\n",
      );
      ctx.skip();
    }
    expect(["matches", "drifts"]).toContain(breakGlass!.status);
  });

  it("reads the default app management policy on beta, with the shape the Application Policies comparison relies on", async () => {
    // Beta-only properties (DEV 2026-12-01): audiences and the service
    // principal credential restrictions; null until configured, never absent.
    const policy = (await (await appOnly("/policies/defaultAppManagementPolicy", { beta: true })).json()) as {
      isEnabled: unknown;
      applicationRestrictions: Record<string, unknown>;
      servicePrincipalRestrictions: Record<string, unknown>;
    };
    expect(policy.isEnabled).toEqual(expect.any(Boolean));
    expect(policy.applicationRestrictions).toHaveProperty("audiences");
    expect(policy.applicationRestrictions.passwordCredentials).toEqual(expect.any(Array));
    expect(policy.servicePrincipalRestrictions).toHaveProperty("credentials");
    // The custom policy list answers these permissions too.
    expect((await appOnly("/policies/appManagementPolicies", { beta: true })).status).toBe(200);
  });

  it("reads the password setting on beta: v1.0 does not return it", async () => {
    const config = (await (await appOnly(
      "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Password",
      { beta: true },
    )).json()) as { allowPasswordChangeAfterSecureSignIn?: unknown };
    expect(config.allowPasswordChangeAfterSecureSignIn).toEqual(expect.any(Boolean));
  });

  it("reads report suspicious activity on beta: v1.0 does not return it", async () => {
    const read = async (beta?: true) =>
      (await (await appOnly("/policies/authenticationMethodsPolicy", { beta })).json()) as {
        reportSuspiciousActivitySettings?: { state: unknown; includeTarget: { id: unknown } };
      };
    const settings = (await read(true)).reportSuspiciousActivitySettings;
    expect(["default", "enabled", "disabled"]).toContain(settings?.state);
    expect(settings?.includeTarget.id).toEqual(expect.any(String));
    // Once v1.0 returns it, the catalog can drop beta (backlog P42).
    expect(await read()).not.toHaveProperty("reportSuspiciousActivitySettings");
  });

  it("reads the admin consent workflow with its three switches", async () => {
    const policy = (await (await appOnly("/policies/adminConsentRequestPolicy")).json()) as Record<string, unknown>;
    for (const key of ["isEnabled", "notifyReviewers", "remindersEnabled"]) expect(policy[key], key).toEqual(expect.any(Boolean));
  });

  it("reads the group settings templates with the defaults the comparison applies while nobody changed a setting", async () => {
    const { value } = (await (await appOnly("/groupSettingTemplates")).json()) as {
      value: { id: string; values: { name: string; defaultValue: string }[] }[];
    };
    const defaultOf = (id: string, name: string) =>
      value.find((t) => t.id === id)?.values.find((v) => v.name === name)?.defaultValue.toLowerCase();
    expect(defaultOf("5cf42378-d67d-4f36-ba46-e8b86229381d", "LockoutThreshold")).toBe("10");
    expect(defaultOf("5cf42378-d67d-4f36-ba46-e8b86229381d", "LockoutDurationInSeconds")).toBe("60");
    expect(defaultOf("62375ab9-6b52-47ed-826b-58e47e0e304b", "AllowGuestsToBeGroupOwner")).toBe("false");
  });

  it("returns the two authorization policy switches; an unset risky-app consent is null, never absent", async () => {
    const policy = (await (await appOnly("/policies/authorizationPolicy")).json()) as Record<string, unknown>;
    expect([true, false, null]).toContain(policy.allowUserConsentForRiskyApps);
    expect(policy.allowedToUseSSPR).toEqual(expect.any(Boolean));
  });

  it("reads user consent capitalised, as the case-insensitive comparison expects", async (ctx) => {
    const body = (await (await appOnly("/policies/authorizationPolicy?$select=defaultUserRolePermissions")).json()) as {
      defaultUserRolePermissions: { permissionGrantPoliciesAssigned: string[] };
    };
    const forSelf = body.defaultUserRolePermissions.permissionGrantPoliciesAssigned.filter((e) =>
      e.toLowerCase().startsWith("managepermissiongrantsforself."),
    );
    // With user consent off there is nothing to pin: say so instead of passing empty.
    if (forSelf.length === 0) ctx.skip();
    for (const e of forSelf) expect(e.startsWith("ManagePermissionGrantsForSelf.")).toBe(true);
  });
});
