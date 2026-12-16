/**
 * Tests for the 403 discrimination in src/lib/errors.ts.
 *
 * Microsoft Graph returns 403 for two completely different problems:
 *   - Authorization_RequestDenied                  → the API permission is not consented
 *   - Authentication_RequestFromUnsupportedUserRole → consent is fine, the signed-in
 *                                                     user lacks a directory role
 *
 * Telling an admin "grant admin consent" for the second case sends them to the
 * wrong screen entirely (API permissions instead of role assignment / PIM), so
 * the two must never collapse into one message.
 */
import { describe, it, expect } from "vitest";
import {
  GraphApiError,
  isRoleRestrictionError,
  isPermissionError,
  isPremiumLicenseError,
  licenseRequiredOf,
  mapGraphError,
} from "../src/lib/errors";

/** The real payload observed on /beta/reports/servicePrincipalSignInActivities */
const roleRestricted = new GraphApiError(403, {
  error: {
    code: "Authentication_RequestFromUnsupportedUserRole",
    message: "User is not in the allowed roles",
  },
});

/** A genuine missing-consent 403 */
const consentDenied = new GraphApiError(403, {
  error: {
    code: "Authorization_RequestDenied",
    message: "Insufficient privileges to complete the operation.",
  },
});

describe("isRoleRestrictionError", () => {
  it("recognizes the unsupported-user-role code", () => {
    expect(isRoleRestrictionError(roleRestricted)).toBe(true);
  });

  it("falls back to the message when the code is absent", () => {
    const noCode = new GraphApiError(403, {
      error: { code: "", message: "User is not in the allowed roles" },
    });
    expect(isRoleRestrictionError(noCode)).toBe(true);
  });

  it("does NOT match a genuine missing-consent 403", () => {
    expect(isRoleRestrictionError(consentDenied)).toBe(false);
  });

  it("ignores non-Graph errors", () => {
    expect(isRoleRestrictionError(new Error("boom"))).toBe(false);
  });
});

describe("403 branch ordering", () => {
  /*
   * isPermissionError matches ANY 403 — including the role-restriction case.
   * That is why every consumer (e.g. diagHint in lib/graph/appSignInActivity.ts)
   * must test isRoleRestrictionError FIRST. If this expectation ever flips,
   * revisit those call sites.
   */
  it("isPermissionError matches both, so it cannot be checked first", () => {
    expect(isPermissionError(consentDenied)).toBe(true);
    expect(isPermissionError(roleRestricted)).toBe(true);
  });
});

describe("mapGraphError", () => {
  it("gives role guidance, not consent guidance, for the role error", () => {
    const msg = mapGraphError(roleRestricted.status, roleRestricted.body);
    expect(msg).toMatch(/directory role/i);
    expect(msg).not.toMatch(/grant admin consent/i);
  });

  it("still gives consent guidance for a real consent denial", () => {
    const msg = mapGraphError(consentDenied.status, consentDenied.body);
    expect(msg).toMatch(/admin consent/i);
  });
});

/**
 * The P2 gate on the PIM schedule endpoints.
 *
 * Verbatim payload from /roleManagement/directory/roleEligibilityScheduleInstances
 * on a tenant without P2 (observed 2026-08-21). It is pinned because the
 * detector used to miss it: isPremiumLicenseError matched only the code
 * Authentication_RequestFromNonPremiumTenantOrB2CTenant, and its message
 * fallback requires the word "premium" — which this message does not contain.
 * The result was a licensing fact reported as a generic failure, and the
 * analyzer could not tell "PIM does not exist here" from "PIM is unreadable".
 */
const noPremiumLicense = new GraphApiError(400, {
  error: {
    code: "AadPremiumLicenseRequired",
    message:
      "The tenant needs to have Microsoft Entra ID P2 or Microsoft Entra ID Governance license.",
  },
});

describe("premium license errors", () => {
  it("recognises AadPremiumLicenseRequired", () => {
    expect(isPremiumLicenseError(noPremiumLicense)).toBe(true);
  });

  it("does not rely on the word 'premium' being in the message", () => {
    // The regression that motivated this: the message says "Microsoft Entra ID
    // P2 ... license", never "premium", so the message fallback cannot catch it.
    const msg = noPremiumLicense.body?.error?.message?.toLowerCase() ?? "";
    expect(msg).not.toContain("premium");
  });

  it("gives a licensing explanation, not the generic fallback", () => {
    const msg = mapGraphError(400, noPremiumLicense.body);
    expect(msg).toContain("P2");
    expect(msg).not.toContain("unexpected error");
  });

  it("is not confused with a consent or role problem", () => {
    expect(isPermissionError(noPremiumLicense)).toBe(false);
    expect(isRoleRestrictionError(noPremiumLicense)).toBe(false);
    expect(isPremiumLicenseError(consentDenied)).toBe(false);
    expect(isPremiumLicenseError(roleRestricted)).toBe(false);
  });
});

describe("a licence refusal under a generic code", () => {
  /** The real PATCH answer of the password policy in a tenant without P1 (seen live 2026-12-16). */
  const passwordPolicyUnlicensed = new GraphApiError(400, {
    error: {
      code: "badRequest",
      message:
        "The Password policy property 'allowPasswordChangeAfterSecureSignIn' requires an active Microsoft Entra ID P1 or P2 license.",
    },
  });

  it("says P1 or P2 is missing, not 'unexpected error'", () => {
    expect(isPremiumLicenseError(passwordPolicyUnlicensed)).toBe(true);
    expect(licenseRequiredOf(passwordPolicyUnlicensed)).toEqual({ licenseRequired: "P1" });
    expect(mapGraphError(400, passwordPolicyUnlicensed.body)).toBe(
      "This tenant has no Microsoft Entra ID P1 or P2 license, which this action needs.",
    );
  });

  it("leaves a plain bad request alone", () => {
    const plain = { error: { code: "badRequest", message: "Invalid value for property 'state'." } };
    expect(mapGraphError(400, plain)).toContain("unexpected error");
  });
});

describe("licenseRequiredOf", () => {
  /** A licence error with only a message to go by (spec decision 47). */
  const byMessage = (message: string) => new GraphApiError(403, { error: { code: "Forbidden", message } });

  it("names P1 for the non-premium-tenant code and P2 for AadPremiumLicenseRequired", () => {
    const p1 = new GraphApiError(403, { error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant", message: "x" } });
    expect(licenseRequiredOf(p1)).toEqual({ licenseRequired: "P1" });
    expect(licenseRequiredOf(noPremiumLicense)).toEqual({ licenseRequired: "P2" });
  });

  it("names P1 for a message naming a B2C tenant", () => {
    expect(licenseRequiredOf(byMessage("Neither tenant is B2C or tenant doesn't have premium license"))).toEqual({ licenseRequired: "P1" });
  });

  it("names P1 for a message naming a non-premium tenant", () => {
    expect(licenseRequiredOf(byMessage("Request from a non-premium tenant needs a premium license"))).toEqual({ licenseRequired: "P1" });
  });

  it("names P2 for any other premium-licence message, nothing for other errors", () => {
    expect(licenseRequiredOf(byMessage("This feature requires a premium license"))).toEqual({ licenseRequired: "P2" });
    expect(licenseRequiredOf(consentDenied)).toEqual({});
  });
});
