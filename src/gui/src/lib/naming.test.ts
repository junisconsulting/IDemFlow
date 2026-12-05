/**
 * Tests for the group-naming validator (src/lib/naming.ts), v2.0 schema.
 *
 * These replace the v1.3 characterization tests wholesale. The old suite
 * pinned `grp-{paradigm}-{tier}-…`, which the convention no longer permits —
 * it specified the thing being replaced, so keeping it green was not an
 * option. What carries over is the intent: pin the parsing semantics,
 * including the awkward corners, so a future change to them fails loudly.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_GROUP_NAMING_CONVENTION,
  buildGroupName,
  isManagedGroup,
  parseGroupName,
  rolesForFamily,
} from "@/lib/naming";
import type { GroupNamingConvention } from "@/types/group";

/** Violations of `error` severity — the ones that make a name invalid. */
const errors = (name: string) =>
  parseGroupName(name)
    .violations.filter((v) => v.severity === "error")
    .map((v) => v.message);

describe("parseGroupName — workload families", () => {
  it("parses an Azure subscription-scope name into all segments", () => {
    const r = parseGroupName("grp-az-lz-payments-prod-lzengineer");
    expect(r.valid).toBe(true);
    expect(r.violations).toEqual([]);
    expect(r.family).toBe("az");
    expect(r.scope).toBe("lz-payments-prod");
    expect(r.roleName).toBe("lzengineer");
    expect(r.suffix).toBeNull();
    expect(r.tier).toBe("t1");
  });

  it("absorbs any number of middle segments into the scope", () => {
    const r = parseGroupName("grp-az-lz-payments-prod-rg-data-contributor");
    expect(r.valid).toBe(true);
    expect(r.scope).toBe("lz-payments-prod-rg-data");
    expect(r.roleName).toBe("contributor");
  });

  it("treats the management-group token as ordinary scope", () => {
    const r = parseGroupName("grp-az-mg-tenantroot-owner");
    expect(r.valid).toBe(true);
    expect(r.scope).toBe("mg-tenantroot");
    expect(r.tier).toBe("t0");
  });

  it("extracts an allowlisted suffix as the last segment", () => {
    const r = parseGroupName("grp-spo-saleshub-member-readonly");
    expect(r.valid).toBe(true);
    expect(r.scope).toBe("saleshub");
    expect(r.roleName).toBe("member");
    expect(r.suffix).toBe("readonly");
  });

  it("requires the scope-tag token for Intune, via the int-st family", () => {
    const ok = parseGroupName("grp-int-st-corpdevices-devicemanager");
    expect(ok.valid).toBe(true);
    expect(ok.family).toBe("int-st");
    expect(ok.scope).toBe("corpdevices");

    // A plain `grp-int-…` is not a family at all.
    expect(errors("grp-int-corpdevices-devicemanager")).toHaveLength(1);
  });
});

describe("parseGroupName — tier derivation", () => {
  // The whole reason the role table is keyed on (family, role): reading the
  // tier off the role name alone would call every SharePoint owner group T0.
  it("derives a different tier for the same role name per family", () => {
    expect(parseGroupName("grp-az-lz-payments-prod-owner").tier).toBe("t0");
    expect(parseGroupName("grp-spo-saleshub-owner").tier).toBe("t1");
  });

  it("leaves the tier null for an unknown role and warns without invalidating", () => {
    const r = parseGroupName("grp-az-lz-payments-prod-customrole");
    expect(r.valid).toBe(true);
    expect(r.tier).toBeNull();
    expect(r.violations).toHaveLength(1);
    expect(r.violations[0].severity).toBe("advisory");
    expect(r.violations[0].segment).toBe("role");
  });

  it("does not leak a role across families", () => {
    // `lzengineer` exists under az, not under fabric — so the same trailing
    // word is a known role in one family and a custom role in the other.
    expect(parseGroupName("grp-az-prod-lzengineer").tier).toBe("t1");
    expect(parseGroupName("grp-fabric-prod-lzengineer").tier).toBeNull();
  });
});

describe("parseGroupName — purpose families", () => {
  it.each([
    ["grp-persona-admin", "persona", "admin"],
    ["grp-ca-exclude-breakglass", "ca-exclude", "breakglass"],
    ["grp-protect-adminaccounts", "protect", "adminaccounts"],
    ["grp-lic-m365-e5", "lic", "m365-e5"],
    ["grp-app-idemflow-admin", "app", "idemflow-admin"],
  ])("parses %s without a role segment", (name, family, scope) => {
    const r = parseGroupName(name);
    expect(r.valid).toBe(true);
    expect(r.family).toBe(family);
    expect(r.scope).toBe(scope);
    expect(r.roleName).toBeNull();
    expect(r.tier).toBeNull();
  });

  it("matches the longest family token first", () => {
    // `fabric-ts` must win over `fabric`, or a tenant-setting target would be
    // read as a workspace named `ts` with the setting name as its role.
    const ts = parseGroupName("grp-fabric-ts-createworkspaces");
    expect(ts.family).toBe("fabric-ts");
    expect(ts.scope).toBe("createworkspaces");
    expect(ts.roleName).toBeNull();

    const ws = parseGroupName("grp-fabric-salesreporting-contributor");
    expect(ws.family).toBe("fabric");
    expect(ws.roleName).toBe("contributor");
  });

  it("keeps SCIM in the role-carrying set", () => {
    const r = parseGroupName("grp-scim-aws-ec2admin");
    expect(r.family).toBe("scim");
    expect(r.scope).toBe("aws");
    expect(r.roleName).toBe("ec2admin");
  });

  it("enforces the two-segment minimum for lifecycle workflows", () => {
    expect(parseGroupName("grp-lcw-trigger-depttransfer").valid).toBe(true);
    expect(errors("grp-lcw-trigger")).toHaveLength(1);
  });
});

describe("parseGroupName — rejections", () => {
  it("rejects a name that is not lowercase", () => {
    expect(errors("GRP-AZ-Prod-Owner")).toContain("Group names must be lowercase.");
  });

  it("rejects a missing prefix", () => {
    const r = parseGroupName("az-lz-payments-prod-owner");
    expect(r.valid).toBe(false);
    expect(r.violations[0].segment).toBe("prefix");
  });

  it("rejects an unknown family", () => {
    const r = parseGroupName("grp-exo-global-exchangeadmin");
    expect(r.valid).toBe(false);
    expect(r.violations[0].segment).toBe("family");
  });

  it("rejects the superseded v1.3 schema", () => {
    // `rbac` is not a family. This is the migration signal: a v1.3 name does
    // not quietly half-parse, it reports.
    const r = parseGroupName("grp-rbac-t0-entra-global-globaladmin");
    expect(r.valid).toBe(false);
    expect(r.family).toBeNull();
  });

  it("rejects a workload family with no scope before the role", () => {
    expect(errors("grp-az-owner")).not.toHaveLength(0);
  });

  // Regression: this used to parse as scope `lz-prod-owner`, role `badsuffix`,
  // valid: true — the real role silently moved into the scope.
  it("rejects an unallowlisted suffix instead of absorbing it as the role", () => {
    const r = parseGroupName("grp-az-lz-prod-owner-badsuffix");
    expect(r.valid).toBe(false);
    expect(r.violations.some((v) => v.segment === "suffix")).toBe(true);
  });

  // These used to be filtered away before parsing, so both reported valid
  // and the malformed name never surfaced anywhere.
  it.each(["grp-az-sub1--owner", "grp-az-sub1-owner-", "grp--az-sub1-owner"])(
    "rejects %s for an empty segment",
    (name) => {
      expect(parseGroupName(name).valid).toBe(false);
    },
  );

  it("still allows a custom role that merely looks like a suffix position", () => {
    // `prod` is not a known role, so nothing suggests `customrole` is a
    // mangled suffix — this stays an advisory, not an error.
    const r = parseGroupName("grp-az-prod-customrole");
    expect(r.valid).toBe(true);
    expect(r.violations.every((v) => v.severity === "advisory")).toBe(true);
  });
});

describe("buildGroupName", () => {
  it("round-trips every shipped family through the parser", () => {
    for (const family of DEFAULT_GROUP_NAMING_CONVENTION.families) {
      // `scim` carries a role but has no table entries on purpose: the role
      // is the target system's own name (`ec2admin`), which cannot be
      // enumerated in advance. Such a name is valid with an advisory.
      const roles = rolesForFamily(family.token);
      const roleName = family.hasRole ? (roles[0]?.name ?? "targetrole") : undefined;
      const scope = Array.from({ length: family.minScopeSegments }, (_, i) => `s${i}`).join("-");
      const name = buildGroupName({ family: family.token, scope, roleName });

      const parsed = parseGroupName(name);
      expect(parsed.valid, `${family.token} -> ${name}`).toBe(true);
      expect(parsed.family).toBe(family.token);
      expect(parsed.scope).toBe(scope);
      expect(parsed.roleName).toBe(roleName ?? null);
    }
  });

  it("leaves SCIM roles as advisory rather than inventing a table for them", () => {
    const r = parseGroupName("grp-scim-aws-ec2admin");
    expect(r.valid).toBe(true);
    expect(r.tier).toBeNull();
    expect(r.violations.map((v) => v.severity)).toEqual(["advisory"]);
  });

  it("appends an optional suffix last", () => {
    expect(
      buildGroupName({ family: "spo", scope: "saleshub", roleName: "member", suffix: "readonly" }),
    ).toBe("grp-spo-saleshub-member-readonly");
  });

  it("omits absent optional parts rather than leaving empty segments", () => {
    expect(buildGroupName({ family: "persona", scope: "guest" })).toBe("grp-persona-guest");
  });
});

describe("isManagedGroup", () => {
  it("accepts convention names and rejects everything else", () => {
    expect(isManagedGroup("grp-az-lz-prod-owner")).toBe(true);
    expect(isManagedGroup("All Company")).toBe(false);
    expect(isManagedGroup("sg-az-lz-prod-owner")).toBe(false);
  });
});

describe("fail-safe on a degenerate convention", () => {
  // Mirrors mergeNamingConventions on the backend: a convention that cannot
  // classify anything must fall back rather than report every group in the
  // tenant as a violation.
  const broken = { families: [], suffixes: [], roles: [] };

  it("falls back to the shipped default when families are missing", () => {
    const r = parseGroupName("grp-az-lz-prod-owner", broken as GroupNamingConvention);
    expect(r.valid).toBe(true);
    expect(r.tier).toBe("t0");
  });

  it("falls back when roles are missing", () => {
    const noRoles = { ...DEFAULT_GROUP_NAMING_CONVENTION, roles: [] };
    expect(parseGroupName("grp-az-lz-prod-owner", noRoles).tier).toBe("t0");
  });

  it("honours a genuine override instead of falling back", () => {
    const custom: GroupNamingConvention = {
      families: [{ token: "hr", label: "HR", hasRole: true, minScopeSegments: 1 }],
      suffixes: ["readonly"],
      roles: [{ name: "approver", family: "hr", tier: "t2" }],
    };
    const r = parseGroupName("grp-hr-payroll-approver", custom);
    expect(r.valid).toBe(true);
    expect(r.family).toBe("hr");
    expect(r.tier).toBe("t2");
    // …and the shipped families are gone under that override.
    expect(parseGroupName("grp-az-lz-prod-owner", custom).valid).toBe(false);
  });
});
