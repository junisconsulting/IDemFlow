/**
 * Tenant documentation labels (visuals spec 6–8, 42): every setting any
 * posture of the catalog verifies has an Entra admin center label, and value
 * labels cover the desired values.
 */
import { describe, expect, it } from "vitest";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import { enumerateDesiredLeaves } from "@/lib/baselines/baselineDiff";
import {
  SETTING_LABELS,
  authMethodCombinationLabel,
  settingLabel,
  settingValueLabel,
} from "@/lib/baselines/tenantDocumentation/settingLabels";

/** Every leaf of every non-aggregate resource of every posture (not only the active ones). */
const LEAVES = POSTURE_CATALOG.flatMap((c) => c.postures)
  .flatMap((p) => p.resources)
  .filter((r) => !r.aggregateCheck)
  .flatMap((r) =>
    enumerateDesiredLeaves(r.desired).map((l) => ({ resourceType: r.resourceType, path: l.propertyName, value: l.desiredValue })),
  );

describe("setting labels", () => {
  it("label every property a posture of the catalog verifies", () => {
    expect(LEAVES.length).toBeGreaterThan(30);
    const missing = LEAVES.filter((l) => settingLabel(l.resourceType, l.path) === undefined).map(
      (l) => `${l.resourceType}::${l.path}`,
    );
    expect(missing).toEqual([]);
  });

  it("map each desired value of a setting with value labels, booleans and combinations", () => {
    const unmapped = LEAVES.filter((l) => {
      const setting = SETTING_LABELS[l.resourceType][l.path];
      const needsLabel = setting.values !== undefined || setting.combinations || typeof l.value === "boolean";
      return needsLabel && settingValueLabel(l.resourceType, l.path, l.value) === undefined;
    }).map((l) => `${l.resourceType}::${l.path}=${JSON.stringify(l.value)}`);
    expect(unmapped).toEqual([]);
  });

  it("read booleans as Yes/No and an inverted admin center switch the other way round", () => {
    const authz = "microsoft.entra.authorizationPolicy";
    expect(settingValueLabel(authz, "defaultUserRolePermissions.allowedToCreateApps", false)).toBe("No");
    expect(settingValueLabel(authz, "blockMsolPowerShell", true)).toBe("Yes");
    expect(settingValueLabel(authz, "defaultUserRolePermissions.allowedToCreateTenants", false)).toBe("Yes");
    expect(settingValueLabel(authz, "defaultUserRolePermissions.allowedToCreateTenants", true)).toBe("No");
  });

  it("label enumeration values, including cross-tenant targets in any key order", () => {
    const xt = "microsoft.entra.crossTenantAccessPolicyConfigurationDefault";
    expect(settingValueLabel(xt, "b2bCollaborationInbound.usersAndGroups.accessType", "blocked")).toBe("Block access");
    expect(
      settingValueLabel(xt, "b2bDirectConnectOutbound.usersAndGroups.targets", [{ targetType: "user", target: "AllUsers" }]),
    ).toBe("All users in this tenant");
    expect(settingValueLabel("microsoft.entra.authenticationMethodPolicySms", "state", "disabled")).toBe("No");
  });

  it("name authentication strength combinations with Microsoft's method names, sorted", () => {
    expect(authMethodCombinationLabel("fido2")).toBe("Passkeys (FIDO2)");
    expect(authMethodCombinationLabel("microsoftAuthenticatorPush,password")).toBe(
      "Microsoft Authenticator (push notification) + Password",
    );
    expect(authMethodCombinationLabel("password,newMethod")).toBe("Password + newMethod");
    expect(
      settingValueLabel("microsoft.entra.authenticationStrengthPolicy", "allowedCombinations", [
        "x509CertificateMultiFactor",
        "fido2",
      ]),
    ).toBe("Certificate-based authentication (multifactor); Passkeys (FIDO2)");
  });

  it("leave unknown settings and values to the caller", () => {
    expect(settingValueLabel("microsoft.entra.authorizationPolicy", "allowInvitesFrom", "somethingNew")).toBeUndefined();
    expect(settingValueLabel("microsoft.entra.authenticationMethodPolicyTemporary", "minimumLifetimeInMinutes", 60)).toBeUndefined();
    expect(settingValueLabel("x", "y", true)).toBeUndefined();
    expect(settingLabel("x", "toString")).toBeUndefined();
    expect(settingLabel("microsoft.entra.authorizationPolicy", "toString")).toBeUndefined();
    expect(settingValueLabel("microsoft.entra.authenticationMethodPolicySms", "state", "toString")).toBeUndefined();
  });
});
