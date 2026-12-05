/**
 * Tests for naming-config.cjs — the shape gate on the two configurable
 * naming conventions.
 *
 * What makes these worth having: the failure mode on the other side of this
 * gate is silent and total. A convention with no families makes every group
 * in the tenant unparseable, and a CA segment whose regex does not compile
 * makes every policy a violation. Both would look like a governance
 * catastrophe rather than a config typo, so a broken value has to degrade to
 * the shipped recommendation instead of being handed to the parser.
 */
import { describe, it, expect } from "vitest";
// CommonJS import — Vitest handles the interop; tests/ is outside tsc -b.
import {
  validateGroupNamingConvention,
  validateCaNamingSchema,
  sanitizeGroupConvention,
  sanitizeCaSchema,
  // @ts-expect-error — plain CJS module, no type declarations.
} from "../naming-config.cjs";

const groupConvention = () => ({
  families: [
    { token: "az", label: "Azure RBAC", hasRole: true, minScopeSegments: 1 },
    { token: "ca-exclude", label: "CA exclusion", hasRole: false, minScopeSegments: 1 },
  ],
  suffixes: ["readonly"],
  roles: [{ name: "owner", family: "az", tier: "t0" }],
});

const caSchema = () => ({
  separator: "-",
  segments: [
    { name: "Number", kind: "regex", pattern: "CA\\d{3}" },
    { name: "Audience", kind: "enum", values: ["ADM", "GST"] },
    {
      name: "Control",
      kind: "enum",
      role: "control",
      values: [{ value: "ReqMFA", implies: "grant" }],
    },
  ],
});

describe("validateGroupNamingConvention", () => {
  it("accepts a well-formed convention", () => {
    expect(validateGroupNamingConvention(groupConvention())).toBeNull();
  });

  it("accepts null as 'use the shipped recommendation'", () => {
    expect(validateGroupNamingConvention(null)).toBeNull();
  });

  it.each([
    ["no families", { families: [] }],
    ["a duplicate family token", {
      families: [
        { token: "az", label: "A", hasRole: true, minScopeSegments: 1 },
        { token: "az", label: "B", hasRole: true, minScopeSegments: 1 },
      ],
    }],
    ["a family without a label", {
      families: [{ token: "az", label: "  ", hasRole: true, minScopeSegments: 1 }],
    }],
    ["a non-boolean hasRole", {
      families: [{ token: "az", label: "A", hasRole: "yes", minScopeSegments: 1 }],
    }],
    ["a hyphenated role name", { roles: [{ name: "lz-engineer", family: "az", tier: "t1" }] }],
    ["an invalid tier", { roles: [{ name: "owner", family: "az", tier: "t3" }] }],
    ["a suffix with a hyphen", { suffixes: ["read-only"] }],
  ])("rejects %s", (_label, patch) => {
    expect(validateGroupNamingConvention({ ...groupConvention(), ...patch })).not.toBeNull();
  });

  // The cross-reference is the one semantic rule here: a role pointing at a
  // family that does not exist can never match, so it is dead config that
  // would quietly cost the tier on every group using that role.
  it("rejects a role referencing an unknown family", () => {
    const err = validateGroupNamingConvention({
      ...groupConvention(),
      roles: [{ name: "owner", family: "spo", tier: "t1" }],
    });
    expect(err).toContain("unknown family");
  });
});

describe("validateCaNamingSchema", () => {
  it("accepts a well-formed schema", () => {
    expect(validateCaNamingSchema(caSchema())).toBeNull();
  });

  it("rejects a pattern that is not a valid regular expression", () => {
    const broken = caSchema();
    broken.segments[0].pattern = "CA(\\d{3}"; // unbalanced group
    expect(validateCaNamingSchema(broken)).toContain("not a valid regular expression");
  });

  it("judges the pattern as the parser will anchor it, not bare", () => {
    // caNaming.ts compiles every pattern as ^(?:…)$, and that wrapper can
    // rescue a pattern that is invalid on its own: `a)(b` throws as a bare
    // regex but is a perfectly valid `^(?:a)(b)$`. Validating the bare form
    // would therefore reject a schema that works at runtime. Accepting it
    // here is deliberate — the check must model the parser, not RegExp.
    const s = caSchema();
    s.segments[0].pattern = "a)(b";
    expect(() => new RegExp("a)(b")).toThrow();
    expect(validateCaNamingSchema(s)).toBeNull();
  });

  it("rejects more than one control segment", () => {
    const two = caSchema();
    two.segments.push({
      name: "Second",
      kind: "enum",
      role: "control",
      values: [{ value: "CAE", implies: "session" }],
    });
    expect(validateCaNamingSchema(two)).toContain("At most one segment");
  });

  it("rejects a control segment that is not an enum", () => {
    const bad = caSchema();
    bad.segments[2] = { name: "Control", kind: "regex", pattern: ".*", role: "control" };
    expect(validateCaNamingSchema(bad)).not.toBeNull();
  });

  it("rejects an implies value outside grant/session", () => {
    const bad = caSchema();
    bad.segments[2].values = [{ value: "ReqMFA", implies: "block" }];
    expect(validateCaNamingSchema(bad)).not.toBeNull();
  });

  it("accepts a schema with no control segment (the documented opt-out)", () => {
    const optOut = caSchema();
    optOut.segments = optOut.segments.slice(0, 2);
    expect(validateCaNamingSchema(optOut)).toBeNull();
  });
});

describe("sanitize on read", () => {
  it("passes a sound convention through unchanged", () => {
    const c = groupConvention();
    expect(sanitizeGroupConvention(c)).toBe(c);
  });

  it("degrades a broken convention to null rather than to a partial object", () => {
    // Null is what the frontend reads as "use the shipped recommendation".
    // Returning the broken object, or a repaired half of it, is what would
    // flood the Groups page with findings.
    expect(sanitizeGroupConvention({ ...groupConvention(), families: [] })).toBeNull();
    expect(sanitizeGroupConvention("nonsense")).toBeNull();
    expect(sanitizeGroupConvention(undefined)).toBeNull();
  });

  it("degrades a broken CA schema to null", () => {
    const broken = caSchema();
    broken.segments[0].pattern = "CA(\\d{3}";
    expect(sanitizeCaSchema(broken)).toBeNull();
    expect(sanitizeCaSchema({ separator: "-", segments: [] })).toBeNull();
  });
});
