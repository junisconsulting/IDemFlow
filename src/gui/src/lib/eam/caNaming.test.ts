import { describe, it, expect } from "vitest";
import {
  DEFAULT_CA_NAMING_SCHEMA,
  checkCaPolicyNaming,
  parseCaPolicyName,
} from "@/lib/eam/caNaming";
import type { CaPolicy } from "@/types/conditionalAccess";
import type { CaNamingSchema } from "@/types/caGovernance";

/**
 * Names that follow this convention (synthetic, covering every axis the
 * tests need). They are the regression anchor for the shipped schema:
 * if a schema change starts rejecting a name that a conforming tenant
 * uses today, that is a bug in the schema, not in the tenant.
 */
const CONFORMING_POLICY_NAMES = [
  "CA001-GLB-AllApps-AnyOS-Legacy-AnyLoc-Block",
  "CA120-ADM-SecurityInfoReg-AnyOS-AnyCli-TrustedLocation-ReqPhishResistantMFA",
  "CA121-ADM-AllApps-Win-AnyCli-AnyLoc-ReqPhishResistantMFA",
  "CA122-ADM-AllApps-AnyOS-Browser-AnyLoc-PersistBrowserNever",
  "CA123-ADM-AuthCtxPIM-macOS-AnyCli-AnyLoc-SignInFreqEveryTime",
  "CA130-ADM-SalesPortal-Win-Browser-TrustedLocation-ReqCompliant",
  "CA400-GST-AllApps-iOS-ModernClient-UntrustedLocation-ReqMFA",
  "CA420-GST-AzurePortal-Android-AnyCli-AnyLoc-Block",
];

/** Minimal CA policy; every field the checks read is overridable. */
function policy(displayName: string, overrides: Partial<CaPolicy> = {}): CaPolicy {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    displayName,
    state: "enabled",
    createdDateTime: "2026-01-01T00:00:00Z",
    modifiedDateTime: "2026-01-02T00:00:00Z",
    conditions: {},
    grantControls: null,
    sessionControls: null,
    ...overrides,
  };
}

const GRANT = { operator: "OR" as const, builtInControls: ["mfa"] };
const SESSION = { persistentBrowser: { mode: "never" as const, isEnabled: true } };

describe("parseCaPolicyName — the default schema accepts conforming names", () => {
  it.each(CONFORMING_POLICY_NAMES)("accepts %s", (name) => {
    const parsed = parseCaPolicyName(name);
    expect(parsed.violations, `unexpected violations for ${name}`).toEqual([]);
    expect(parsed.valid).toBe(true);
  });

  it("reads every segment into the result", () => {
    const parsed = parseCaPolicyName(
      "CA124-ADM-MyApps-AnyOS-AnyCli-AnyLoc-ReqBootstrapStrength",
    );
    expect(parsed.segments).toEqual({
      Number: "CA124",
      Audience: "ADM",
      Resource: "MyApps",
      Platform: "AnyOS",
      Client: "AnyCli",
      Location: "AnyLoc",
      Control: "ReqBootstrapStrength",
    });
  });

  it("accepts a PascalCase application name in the open Resource axis", () => {
    // The convention allows any app name here, which is why that axis is
    // a regex; e.g. SalesPortal.
    expect(parseCaPolicyName(CONFORMING_POLICY_NAMES[5]).valid).toBe(true);
  });
});

describe("parseCaPolicyName — per-segment failures", () => {
  it("rejects a wrong segment count and still reports what it parsed", () => {
    const parsed = parseCaPolicyName("CA101-ADM-AllApps");
    expect(parsed.valid).toBe(false);
    expect(parsed.violations[0].segment).toBeNull();
    expect(parsed.violations[0].message).toContain("found 3");
    // The three segments that WERE present are still reported, so the
    // admin does not have to fix the count before seeing the rest.
    expect(parsed.segments).toEqual({
      Number: "CA101",
      Audience: "ADM",
      Resource: "AllApps",
    });
  });

  it("rejects a malformed policy number", () => {
    const parsed = parseCaPolicyName(
      "CA1-ADM-AllApps-AnyOS-AnyCli-AnyLoc-ReqMFA",
    );
    expect(parsed.violations.map((v) => v.segment)).toEqual(["Number"]);
  });

  it("rejects an unknown audience and lists the allowed values", () => {
    const parsed = parseCaPolicyName(
      "CA101-XXX-AllApps-AnyOS-AnyCli-AnyLoc-ReqMFA",
    );
    expect(parsed.violations).toHaveLength(1);
    expect(parsed.violations[0].segment).toBe("Audience");
    expect(parsed.violations[0].message).toContain("GLB, ADM");
  });

  it("rejects a lowercase resource — the axis is shape-checked, not free text", () => {
    const parsed = parseCaPolicyName(
      "CA101-ADM-allApps-AnyOS-AnyCli-AnyLoc-ReqMFA",
    );
    expect(parsed.violations.map((v) => v.segment)).toEqual(["Resource"]);
  });

  it.each([
    ["Platform", "CA101-ADM-AllApps-Windows-AnyCli-AnyLoc-ReqMFA"],
    ["Client", "CA101-ADM-AllApps-AnyOS-AllClients-AnyLoc-ReqMFA"],
    ["Location", "CA101-ADM-AllApps-AnyOS-AnyCli-Anywhere-ReqMFA"],
    ["Control", "CA101-ADM-AllApps-AnyOS-AnyCli-AnyLoc-RequireMFA"],
  ])("rejects an invalid %s", (segment, name) => {
    const parsed = parseCaPolicyName(name);
    expect(parsed.violations.map((v) => v.segment)).toEqual([segment]);
  });

  it("reports every bad segment at once", () => {
    const parsed = parseCaPolicyName(
      "CA101-XXX-AllApps-Windows-AnyCli-AnyLoc-ReqMFA",
    );
    expect(parsed.violations.map((v) => v.segment)).toEqual([
      "Audience",
      "Platform",
    ]);
  });
});

describe("checkCaPolicyNaming — the name must match the policy body", () => {
  it("accepts a grant-control name on a policy with grant controls only", () => {
    const parsed = checkCaPolicyNaming(
      policy(CONFORMING_POLICY_NAMES[1], { grantControls: GRANT }),
    );
    expect(parsed.promisedControl).toBe("grant");
    expect(parsed.valid).toBe(true);
  });

  it("accepts a session-control name on a policy with session controls only", () => {
    const parsed = checkCaPolicyNaming(
      policy(CONFORMING_POLICY_NAMES[3], { sessionControls: SESSION }),
    );
    expect(parsed.promisedControl).toBe("session");
    expect(parsed.valid).toBe(true);
  });

  it("flags a name promising a grant control on a session-only policy", () => {
    // The defect this whole module exists for: the list shows a policy
    // called "…-ReqPhishResistantMFA" that enforces no grant control.
    const parsed = checkCaPolicyNaming(
      policy(CONFORMING_POLICY_NAMES[1], { sessionControls: SESSION }),
    );
    expect(parsed.valid).toBe(false);
    expect(parsed.violations).toHaveLength(2);
    expect(parsed.violations[0].message).toContain("no grant controls");
    expect(parsed.violations[1].message).toContain("also carries session");
  });

  it("flags a name promising a session control on a grant-only policy", () => {
    const parsed = checkCaPolicyNaming(
      policy(CONFORMING_POLICY_NAMES[3], { grantControls: GRANT }),
    );
    expect(parsed.valid).toBe(false);
    expect(parsed.violations[0].message).toContain("no session controls");
  });

  it("flags a policy that carries both control blocks", () => {
    const parsed = checkCaPolicyNaming(
      policy(CONFORMING_POLICY_NAMES[1], {
        grantControls: GRANT,
        sessionControls: SESSION,
      }),
    );
    expect(parsed.valid).toBe(false);
    expect(parsed.violations).toHaveLength(1);
    expect(parsed.violations[0].message).toContain("Split it into a policy pair");
  });

  it("skips the cross-check when the schema marks no control segment", () => {
    // How a tenant that deliberately combines grant and session controls
    // in one policy opts out: drop role:"control" from the schema.
    const noControlRole: CaNamingSchema = {
      ...DEFAULT_CA_NAMING_SCHEMA,
      segments: DEFAULT_CA_NAMING_SCHEMA.segments.map((s) =>
        s.role === "control" ? { ...s, role: undefined } : s,
      ),
    };
    const parsed = checkCaPolicyNaming(
      policy(CONFORMING_POLICY_NAMES[1], { sessionControls: SESSION }),
      noControlRole,
    );
    expect(parsed.promisedControl).toBeNull();
    expect(parsed.valid).toBe(true);
  });
});

describe("checkCaPolicyNaming — a broken schema reports itself", () => {
  it("does not throw on an invalid regex and names the segment", () => {
    const broken: CaNamingSchema = {
      separator: "-",
      segments: [{ name: "Number", kind: "regex", pattern: "CA(\\d{3}" }],
    };
    const parsed = parseCaPolicyName("CA101", broken);
    expect(parsed.valid).toBe(false);
    expect(parsed.violations[0].message).toContain("not a valid regular expression");
  });
});
