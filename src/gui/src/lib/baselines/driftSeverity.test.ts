/**
 * Characterization tests for the drift-severity model.
 *
 * These tests pin down the CURRENT behavior of classifyDrift/severityRank —
 * the only place severity and tier impact are computed (see CLAUDE.md).
 * They intentionally test what the code does today, including known
 * oddities, so future rule-table edits surface as explicit diffs here.
 */

import { describe, it, expect } from "vitest";
import { enumerateDesiredLeaves } from "@/lib/baselines/baselineDiff";
import { classifyDrift, severityRank } from "@/lib/baselines/driftSeverity";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import type { DriftedProperty, DriftSeverity } from "@/types/baselines";

/** Minimal DriftedProperty factory — values are irrelevant to classification */
function prop(propertyName: string): DriftedProperty {
  return { propertyName, currentValue: "live", desiredValue: "desired" };
}

// ── severityRank ─────────────────────────────────────────────────────

describe("severityRank", () => {
  // The numeric ranks are consumed by sorters across the UI — pin them.
  it("assigns the documented numeric ranks", () => {
    expect(severityRank("critical")).toBe(4);
    expect(severityRank("high")).toBe(3);
    expect(severityRank("medium")).toBe(2);
    expect(severityRank("low")).toBe(1);
  });

  it("orders severities strictly critical > high > medium > low", () => {
    const ordered: DriftSeverity[] = ["low", "medium", "high", "critical"];
    for (let i = 1; i < ordered.length; i++) {
      expect(severityRank(ordered[i])).toBeGreaterThan(
        severityRank(ordered[i - 1]),
      );
    }
  });
});

// ── classifyDrift: exact rule matches ────────────────────────────────

describe("classifyDrift — exact (resourceType, property) rules", () => {
  // One representative rule per severity level in the table.
  it("classifies disabled FIDO2 attestation enforcement as critical / T0", () => {
    const result = classifyDrift("microsoft.entra.authenticationMethodPolicyFido2", [
      prop("isAttestationEnforced"),
    ]);
    expect(result.severity).toBe("critical");
    expect(result.tier).toBe("T0");
    expect(result.rationale).toContain("attestation");
  });

  it("classifies Microsoft Authenticator state as high / T0", () => {
    const result = classifyDrift("microsoft.entra.authenticationMethodPolicyAuthenticator", [
      prop("state"),
    ]);
    expect(result.severity).toBe("high");
    expect(result.tier).toBe("T0");
  });

  it("classifies SMS auth method state as medium / T1", () => {
    const result = classifyDrift(
      "microsoft.entra.authenticationmethodpolicysms",
      [prop("state")],
    );
    expect(result.severity).toBe("medium");
    expect(result.tier).toBe("T1");
  });
});

// ── classifyDrift: case-insensitive lookup ───────────────────────────

describe("classifyDrift — case normalization", () => {
  // The catalog writes camelCase resource types; the rule keys are lowercase.
  it("matches PascalCase resource type and property to the same rule", () => {
    const lower = classifyDrift("microsoft.entra.authenticationstrengthpolicy", [
      prop("allowedcombinations"),
    ]);
    const pascal = classifyDrift("Microsoft.Entra.AuthenticationStrengthPolicy", [
      prop("AllowedCombinations"),
    ]);
    expect(pascal).toEqual(lower);
    expect(pascal.severity).toBe("critical");
    expect(pascal.tier).toBe("T0");
  });
});

// ── classifyDrift: cosmetic demotion ─────────────────────────────────

describe("classifyDrift — cosmetic property demotion", () => {
  it("demotes displayName / description / name to low / unscored", () => {
    for (const name of ["displayName", "description", "name"]) {
      const result = classifyDrift("microsoft.entra.authorizationPolicy", [
        prop(name),
      ]);
      expect(result.severity).toBe("low");
      expect(result.tier).toBe("unscored");
    }
  });

  it("cosmetic demotion wins over the resource-type wildcard", () => {
    // authenticationstrengthpolicy::* would classify as high/T0, but the
    // cosmetic check runs before any rule lookup.
    const result = classifyDrift("microsoft.entra.authenticationStrengthPolicy", [
      prop("displayName"),
    ]);
    expect(result.severity).toBe("low");
    expect(result.tier).toBe("unscored");
    expect(result.rationale).toContain("Display-name");
  });
});

// ── classifyDrift: fallbacks ─────────────────────────────────────────

describe("classifyDrift — wildcard and default fallbacks", () => {
  it("uses the resource-type wildcard for unlisted properties", () => {
    // No exact rule for this property; authenticationstrengthpolicy::* applies.
    const result = classifyDrift("microsoft.entra.authenticationStrengthPolicy", [
      prop("requirementsSatisfied"),
    ]);
    expect(result.severity).toBe("high");
    expect(result.tier).toBe("T0");
  });

  it("falls back to medium / unscored for a completely unknown resource type", () => {
    const result = classifyDrift("microsoft.entra.somethingnew", [
      prop("whatever"),
    ]);
    expect(result.severity).toBe("medium");
    expect(result.tier).toBe("unscored");
    expect(result.rationale).toContain("without a specific severity rule");
  });

  it("ranks the same unknown drift on a T0-scoped resource above a T1-scoped one", () => {
    // Tier weighting is encoded in the per-resource wildcards: the
    // authentication strength CA enforces must never rank below a tenant
    // authorization property nobody wrote a rule for.
    const t0 = classifyDrift("microsoft.entra.authenticationStrengthPolicy", [
      prop("someUnknownProp"),
    ]);
    const t1 = classifyDrift("microsoft.entra.authorizationPolicy", [
      prop("someUnknownProp"),
    ]);
    expect(severityRank(t0.severity)).toBeGreaterThan(
      severityRank(t1.severity),
    );
  });
});

// ── classifyDrift: roll-up across multiple properties ────────────────

describe("classifyDrift — multi-property roll-up", () => {
  it("returns low / unscored when no property details exist", () => {
    const result = classifyDrift(
      "microsoft.entra.authenticationStrengthPolicy",
      [],
    );
    expect(result.severity).toBe("low");
    expect(result.tier).toBe("unscored");
    expect(result.rationale).toContain("without property-level details");
  });

  it("inherits the highest severity across properties, tier follows the winner", () => {
    // low (cosmetic) + high (state) + critical (isAttestationEnforced) → critical/T0
    const result = classifyDrift("microsoft.entra.authenticationMethodPolicyFido2", [
      prop("description"),
      prop("state"),
      prop("isAttestationEnforced"),
    ]);
    expect(result.severity).toBe("critical");
    expect(result.tier).toBe("T0");
    expect(result.rationale).toContain("attestation enforcement was disabled");
  });

  it("the winning property's tier is reported even when it differs from siblings", () => {
    // allowInvitesFrom is high/T1; displayName is low/unscored → T1 wins.
    const result = classifyDrift("microsoft.entra.authorizationpolicy", [
      prop("displayName"),
      prop("allowInvitesFrom"),
    ]);
    expect(result.severity).toBe("high");
    expect(result.tier).toBe("T1");
  });

  it("on a severity tie, the FIRST property in the list wins (strict > comparison)", () => {
    // Both rules are "high" but carry different tiers: order decides.
    const t0First = classifyDrift("microsoft.entra.authorizationpolicy", [
      prop("defaultUserRolePermissions"), // high / T0
      prop("allowInvitesFrom"), // high / T1
    ]);
    expect(t0First.severity).toBe("high");
    expect(t0First.tier).toBe("T0");

    const t1First = classifyDrift("microsoft.entra.authorizationpolicy", [
      prop("allowInvitesFrom"), // high / T1
      prop("defaultUserRolePermissions"), // high / T0
    ]);
    expect(t1First.severity).toBe("high");
    expect(t1First.tier).toBe("T1");
  });
});

// ── classifyDrift: dotted Graph paths ────────────

describe("classifyDrift — dotted Graph paths reach their rule", () => {
  // IDemFlow's own diff engine emits dotted paths such as
  // `defaultUserRolePermissions.allowedToCreateApps` (see DriftedProperty
  // in types/baselines.ts); each guardrail has a rule of its own.
  it.each([
    ["allowedToCreateApps", "critical", "T0"],
    ["allowedToCreateTenants", "critical", "T0"],
    ["allowedToCreateSecurityGroups", "high", "T1"],
  ])("classifies defaultUserRolePermissions.%s by its own rule", (leaf, severity, tier) => {
    const dotted = classifyDrift("microsoft.entra.authorizationpolicy", [
      prop(`defaultUserRolePermissions.${leaf}`),
    ]);
    expect(dotted.severity).toBe(severity);
    expect(dotted.tier).toBe(tier);
  });

  it("falls back to the nearest ancestor that has a rule of its own", () => {
    // `inboundtrust` carries a rule; its children do not.
    const result = classifyDrift(
      "microsoft.entra.crossTenantAccessPolicyConfigurationDefault",
      [prop("inboundTrust.isMfaAccepted")],
    );
    expect(result.severity).toBe("high");
    expect(result.tier).toBe("T1");
    expect(result.rationale).toContain("Inbound trust");
  });

  it("walks past ancestors that have no rule", () => {
    const result = classifyDrift(
      "microsoft.entra.crossTenantAccessPolicyConfigurationDefault",
      [prop("b2bCollaborationInbound.usersAndGroups.accessType")],
    );
    expect(result.rationale).toContain("inbound B2B collaboration");
  });

  it("classifies the parent path the diff engine emits for a missing sub-object", () => {
    // baselineDiff stops at the parent when the live sub-object is null.
    const result = classifyDrift("microsoft.entra.authorizationpolicy", [
      prop("defaultUserRolePermissions"),
    ]);
    expect(result.severity).toBe("high");
    expect(result.tier).toBe("T0");
  });

  it.each([
    ["ManagePermissionGrantsForSelf.microsoft-user-default-legacy", "microsoft-user-default-legacy", "high"],
    ["ManagePermissionGrantsForSelf.microsoft-user-default-low", "microsoft-user-default-low", "medium"],
  ])("rates the user consent drift %s by its own rule or the setting's", (_entry, id, severity) => {
    const result = classifyDrift("microsoft.entra.userConsentSetting", [
      prop(`defaultUserRolePermissions.permissionGrantPoliciesAssigned[${id}]`),
    ]);
    expect(result.severity).toBe(severity);
    expect(result.tier).toBe("T1");
  });

  it("rates an app management restriction drift below an array by its side's rule", () => {
    const result = classifyDrift("microsoft.entra.tenantAppManagementPolicy", [
      prop("servicePrincipalRestrictions.passwordCredentials[passwordAddition]"),
    ]);
    expect(result.rationale).toContain("service principal credential restriction");
    expect(result.tier).toBe("T1");
  });

  it("keeps a CA policy name containing dots on its check's wildcard", () => {
    // CA governance findings carry a policy display name, not a Graph
    // path — the ancestor walk must not turn its segments into rules.
    const result = classifyDrift("microsoft.entra.caBreakGlass", [
      prop("CA001.GLB.Block-Legacy"),
    ]);
    expect(result.severity).toBe("critical");
    expect(result.tier).toBe("T0");
  });
});

// ── classifyDrift: every catalog property is scored ──────────────────

/** What a property with no rule of its own classifies as on this type */
function fallbackFor(resourceType: string) {
  return classifyDrift(resourceType, [prop("__no_rule_for_this_property__")]);
}

/**
 * Every leaf path of a desired payload plus each ancestor path — the
 * diff engine reports the parent when the live sub-object is missing.
 */
function declaredPaths(desired: Record<string, unknown>): string[] {
  const paths = new Set<string>();
  for (const { propertyName } of enumerateDesiredLeaves(desired)) {
    const segments = propertyName.split(".");
    for (let i = 1; i <= segments.length; i++) {
      paths.add(segments.slice(0, i).join("."));
    }
  }
  return [...paths];
}

describe("classifyDrift — every catalog property has a severity rule", () => {
  // Aggregate checks report policy names and check ids rather than Graph
  // paths, so only their per-type wildcard can ever apply — by design.
  const diffedResources = POSTURE_CATALOG.flatMap((c) => c.postures)
    .flatMap((p) => p.resources)
    .filter((r) => r.kind !== "aggregate-tier-compliance");

  it("classifies every declared path by a rule, not the type's fallback", () => {
    const unscored: string[] = [];
    for (const resource of diffedResources) {
      const fallback = fallbackFor(resource.resourceType);
      for (const path of declaredPaths(resource.desired)) {
        const result = classifyDrift(resource.resourceType, [prop(path)]);
        if (result.rationale === fallback.rationale) {
          unscored.push(`${resource.resourceType}::${path}`);
        }
      }
    }
    expect(unscored).toEqual([]);
  });
});
