import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  compareAppManagementPolicy,
  compareUserConsent,
  durationSeconds,
} from "@/lib/baselines/appPolicyComparison";
import type { DriftedProperty } from "@/types/baselines";

const ALL = "0001-01-01T00:00:00Z";

/** A live restriction entry as Graph beta returns it. */
function entry(restrictionType: string, extra: Record<string, unknown> = {}) {
  return {
    restrictionType,
    state: "enabled",
    restrictForAppsCreatedAfterDateTime: ALL,
    maxLifetime: null,
    excludeActors: null,
    ...extra,
  };
}

/** A live default policy: the never-configured shape seen in DEV, plus what a test adds. */
function policy(app: Record<string, unknown> = {}, sp: Record<string, unknown> = {}, isEnabled = true) {
  return {
    id: "00000000-0000-0000-0000-000000000000",
    isEnabled,
    applicationRestrictions: {
      audiences: null,
      passwordCredentials: [],
      keyCredentials: [],
      identifierUris: {
        nonDefaultUriAddition: null,
        uriAdditionWithoutUniqueTenantIdentifier: {
          state: "enabled",
          isStateSetByMicrosoft: true,
          restrictForAppsCreatedAfterDateTime: ALL,
          excludeAppsReceivingV2Tokens: true,
          excludeSaml: true,
          excludeActors: null,
        },
      },
      ...app,
    },
    servicePrincipalRestrictions: { credentials: null, passwordCredentials: [], keyCredentials: [], ...sp },
  };
}

const names = (drifts: DriftedProperty[]) => drifts.map((d) => d.propertyName);

describe("compareAppManagementPolicy — per restriction", () => {
  const desired = {
    applicationRestrictions: {
      passwordCredentials: [
        { restrictionType: "passwordLifetime", state: "enabled", maxLifetime: "P180D" },
        { restrictionType: "customPasswordAddition", state: "enabled" },
      ],
      audiences: { personalMicrosoftAccount: { state: "enabled" } },
      identifierUris: { uriAdditionWithoutUniqueTenantIdentifier: { state: "enabled" } },
    },
  };

  it("reports every watched restriction a never-configured tenant lacks, and counts Microsoft's own as enabled", () => {
    expect(names(compareAppManagementPolicy(desired, policy()))).toEqual([
      "applicationRestrictions.passwordCredentials[passwordLifetime]",
      "applicationRestrictions.passwordCredentials[customPasswordAddition]",
      "applicationRestrictions.audiences.personalMicrosoftAccount",
    ]);
  });

  it("matches entries by type, whatever their order", () => {
    const live = policy({
      passwordCredentials: [entry("customPasswordAddition"), entry("passwordLifetime", { maxLifetime: "P90D" })],
      audiences: { personalMicrosoftAccount: { state: "enabled", restrictForAppsCreatedAfterDateTime: ALL } },
    });
    expect(compareAppManagementPolicy(desired, live)).toEqual([]);
  });

  it("counts a blocked password addition for the lifetime cap and the custom-password block", () => {
    const live = policy({
      passwordCredentials: [entry("passwordAddition"), entry("symmetricKeyAddition")],
      audiences: { personalMicrosoftAccount: { state: "enabled" } },
    });
    expect(compareAppManagementPolicy(desired, live)).toEqual([]);
  });

  it("does not let a stand-in count that is itself not enforced", () => {
    const live = policy({
      passwordCredentials: [entry("passwordAddition", { state: "audit" })],
      audiences: { personalMicrosoftAccount: { state: "enabled" } },
    });
    expect(names(compareAppManagementPolicy(desired, live))).toEqual([
      "applicationRestrictions.passwordCredentials[passwordLifetime]",
      "applicationRestrictions.passwordCredentials[customPasswordAddition]",
    ]);
  });

  it.each(["disabled", "audit", "unknownFutureValue"])("treats state %s as drift", (state) => {
    const live = policy({ audiences: { personalMicrosoftAccount: { state } } });
    expect(names(compareAppManagementPolicy(desired, live))).toContain("applicationRestrictions.audiences.personalMicrosoftAccount");
  });

  it("treats a lifetime longer than the cap as drift and a shorter one as compliant", () => {
    const longer = policy({ passwordCredentials: [entry("customPasswordAddition"), entry("passwordLifetime", { maxLifetime: "P365D" })] });
    const shorter = policy({ passwordCredentials: [entry("customPasswordAddition"), entry("passwordLifetime", { maxLifetime: "P30DT12H" })] });
    expect(names(compareAppManagementPolicy(desired, longer))).toContain("applicationRestrictions.passwordCredentials[passwordLifetime]");
    expect(names(compareAppManagementPolicy(desired, shorter))).not.toContain("applicationRestrictions.passwordCredentials[passwordLifetime]");
  });

  it.each(["P1Y", "P6M", "garbage", null])("cannot evaluate a live lifetime of %s", (maxLifetime) => {
    const live = policy({ passwordCredentials: [entry("passwordLifetime", { maxLifetime })] });
    const drift = compareAppManagementPolicy(desired, live).find((d) => d.propertyName.endsWith("[passwordLifetime]"));
    expect(drift?.note).toBe("Value cannot be evaluated.");
  });

  it("cannot evaluate an overridden desired lifetime it cannot parse", () => {
    const override = { applicationRestrictions: { passwordCredentials: [{ restrictionType: "passwordLifetime", state: "enabled", maxLifetime: "P1Y" }] } };
    const live = policy({ passwordCredentials: [entry("passwordLifetime", { maxLifetime: "P30D" })] });
    expect(compareAppManagementPolicy(override, live)[0].note).toBe("Value cannot be evaluated.");
  });

  it("accepts no date and the all-objects date, and reports a later date with what it leaves out", () => {
    const desiredSp = { servicePrincipalRestrictions: { credentials: { foreignServicePrincipalCredentialAddition: { state: "enabled" } } } };
    const at = (date: string | null) =>
      compareAppManagementPolicy(desiredSp, policy({}, {
        credentials: { foreignServicePrincipalCredentialAddition: { state: "enabled", restrictForServicePrincipalsCreatedAfterDateTime: date } },
      }));
    expect(at(null)).toEqual([]);
    expect(at(ALL)).toEqual([]);
    expect(at("2026-11-30T00:00:00Z")[0]).toMatchObject({
      propertyName: "servicePrincipalRestrictions.credentials.foreignServicePrincipalCredentialAddition",
      note: "Applies only to service principals created after 2026-11-30T00:00:00Z.",
    });
  });

  it("requires every credential kind blocked on service principals when the posture says so", () => {
    const desiredSp = {
      servicePrincipalRestrictions: {
        credentials: { credentialAddition: { state: "enabled", excludePasswordCredentials: false, excludeKeyCredentials: false } },
      },
    };
    const live = (excludeKeyCredentials: boolean) =>
      policy({}, {
        credentials: {
          credentialAddition: {
            state: "enabled",
            restrictForServicePrincipalsCreatedAfterDateTime: ALL,
            excludePasswordCredentials: false,
            excludeKeyCredentials,
            excludeSaml: true,
          },
        },
      });
    expect(compareAppManagementPolicy(desiredSp, live(false))).toEqual([]);
    expect(names(compareAppManagementPolicy(desiredSp, live(true)))).toEqual([
      "servicePrincipalRestrictions.credentials.credentialAddition",
    ]);
  });

  it("reports a switched-off policy once and keeps comparing its restrictions", () => {
    const drifts = compareAppManagementPolicy({ isEnabled: true, ...desired }, policy({}, {}, false));
    expect(drifts[0]).toEqual({ propertyName: "isEnabled", desiredValue: true, currentValue: false });
    // The restriction findings stay, so the drift report does not count them as resolved.
    expect(names(drifts).slice(1)).toEqual(names(compareAppManagementPolicy(desired, policy())));
  });

  it("stops watching a restriction an override lowers to another state", () => {
    const lowered = { applicationRestrictions: { audiences: { azureAdMultipleOrgs: { state: "disabled" } } } };
    const live = policy({ audiences: { azureAdMultipleOrgs: { state: "disabled" } } });
    expect(compareAppManagementPolicy(lowered, live)).toEqual([]);
  });

  it("does not watch a sub-object the posture leaves out or sets to null", () => {
    const partial = { applicationRestrictions: { audiences: { azureAdMultipleOrgs: null } } };
    expect(compareAppManagementPolicy(partial, policy())).toEqual([]);
  });

  it("treats an unreadable body like a never-configured one, without throwing", () => {
    expect(names(compareAppManagementPolicy(desired, {}))).toHaveLength(4);
    expect(names(compareAppManagementPolicy(desired, { value: [] }))).toHaveLength(4);
  });

  it("keeps unwatched parts out of a drift's live value, so the fingerprint does not move", () => {
    const hash = (drifts: DriftedProperty[]) =>
      createHash("sha256").update(drifts.map((d) => `${d.propertyName}|${JSON.stringify(d.currentValue ?? null)}`).join("\n")).digest("hex");
    const a = policy({ passwordCredentials: [entry("passwordLifetime", { maxLifetime: "P365D" })] });
    const b = policy({
      passwordCredentials: [
        entry("passwordLifetime", { maxLifetime: "P365D", excludeActors: { customSecurityAttributes: [{ id: "x", value: "y" }] } }),
        entry("symmetricKeyLifetime", { maxLifetime: "P30D" }),
      ],
      redirectUris: { uriWithWildcard: { state: "enabled" } },
    });
    expect(hash(compareAppManagementPolicy(desired, a))).toBe(hash(compareAppManagementPolicy(desired, b)));
  });
});

describe("compareUserConsent", () => {
  const balanced = {
    defaultUserRolePermissions: {
      permissionGrantPoliciesAssigned: [
        "ManagePermissionGrantsForSelf.microsoft-user-default-recommended",
        "ManagePermissionGrantsForSelf.microsoft-user-default-allow-consent-apps",
      ],
    },
  };
  const hardened = { defaultUserRolePermissions: { permissionGrantPoliciesAssigned: [] } };
  const live = (...entries: string[]) => ({ defaultUserRolePermissions: { permissionGrantPoliciesAssigned: entries } });
  const OWNED = "ManagePermissionGrantsForOwnedResource.microsoft-dynamically-managed-permissions-for-team";

  it("reports Microsoft's documented legacy sample, capitalised as Graph returns it", () => {
    expect(compareUserConsent(hardened, live("ManagePermissionGrantsForSelf.microsoft-user-default-legacy"))).toEqual([
      {
        propertyName: "defaultUserRolePermissions.permissionGrantPoliciesAssigned[microsoft-user-default-legacy]",
        desiredValue: [],
        currentValue: "ManagePermissionGrantsForSelf.microsoft-user-default-legacy",
      },
    ]);
    expect(names(compareUserConsent(balanced, live("managePermissionGrantsForSelf.microsoft-user-default-legacy")))).toHaveLength(1);
  });

  it("accepts a subset of the allowlist in any order and ignores owned-resource entries", () => {
    expect(compareUserConsent(balanced, live(OWNED, "managepermissiongrantsforself.MICROSOFT-USER-DEFAULT-RECOMMENDED"))).toEqual([]);
    expect(compareUserConsent(balanced, live(OWNED))).toEqual([]);
    expect(compareUserConsent(hardened, live(OWNED))).toEqual([]);
  });

  it("reports a policy not on the list, such as low-impact consent under Hardened", () => {
    expect(names(compareUserConsent(hardened, live("ManagePermissionGrantsForSelf.microsoft-user-default-low", OWNED)))).toEqual([
      "defaultUserRolePermissions.permissionGrantPoliciesAssigned[microsoft-user-default-low]",
    ]);
  });

  it("leaves the fingerprint alone when only an owned-resource entry changes", () => {
    const a = compareUserConsent(hardened, live("ManagePermissionGrantsForSelf.microsoft-user-default-low"));
    const b = compareUserConsent(hardened, live(OWNED, "ManagePermissionGrantsForSelf.microsoft-user-default-low"));
    expect(b).toEqual(a);
  });

  it("accepts bare policy ids in an overridden allowlist", () => {
    const override = { defaultUserRolePermissions: { permissionGrantPoliciesAssigned: ["microsoft-user-default-low"] } };
    expect(compareUserConsent(override, live("ManagePermissionGrantsForSelf.microsoft-user-default-low", OWNED))).toEqual([]);
  });

  it("does not watch user consent when the posture declares no list", () => {
    expect(compareUserConsent({}, live("ManagePermissionGrantsForSelf.microsoft-user-default-legacy"))).toEqual([]);
  });
});

describe("durationSeconds", () => {
  it.each([
    ["P180D", 180 * 86400],
    ["PT12H", 43200],
    ["P1DT2H3M4S", 86400 + 7200 + 180 + 4],
  ])("parses %s", (value, seconds) => {
    expect(durationSeconds(value)).toBe(seconds);
  });

  it.each(["P1Y", "P2M", "P1W", "P", "PT", "180D", 180, null])("refuses %s", (value) => {
    expect(durationSeconds(value)).toBeNull();
  });
});
