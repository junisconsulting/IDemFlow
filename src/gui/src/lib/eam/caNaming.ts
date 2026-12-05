/**
 * Conditional Access policy-name validation.
 *
 * Mirrors the group-name validator in `lib/naming.ts`, with one
 * deliberate difference: the group convention is a product standard and
 * is hardcoded there, while CA naming differs per tenant. So the schema
 * is data — shipped as a recommendation (`DEFAULT_CA_NAMING_SCHEMA`)
 * and overridable per tenant, which is the same "recommendation in
 * code, override in storage" split the baselines engine already uses.
 *
 * The check that earns this module its keep is not the name itself but
 * the cross-check against the policy body: a name ending in `ReqMFA`
 * tells an admin the policy enforces MFA. If that policy carries only
 * `sessionControls`, the name is lying, and no amount of reading the
 * policy list would reveal it. That check is opt-in — it runs only for
 * a schema that marks one segment `role: "control"`.
 */

import type { CaPolicy } from "@/types/conditionalAccess";
import type {
  CaControlKind,
  CaNamingEnumValue,
  CaNamingSchema,
  CaNamingSegment,
  CaNamingViolation,
  ParsedCaPolicyName,
} from "@/types/caGovernance";

/**
 * The IDemFlow default CA naming schema v1.0:
 *
 *   CA<###>-<Audience>-<Resource>-<Platform>-<Client>-<Location>-<Control>
 *   e.g. CA101-ADM-AllApps-AnyOS-AnyCli-AnyLoc-ReqPhishResistantMFA
 *
 * Shipped as the default so a tenant that follows it needs no setup.
 * The `Resource` axis is a regex rather than an allowlist on purpose:
 * the convention permits any PascalCase application name there
 * (`SalesPortal`, `HrApp`), so an allowlist would reject valid
 * names. Shape is all that axis can honestly assert.
 *
 * Number ranges are tied to audiences in the convention
 * (docs/naming-convention/conditional-access.md; CA100-199 ⇒ ADM).
 * That is a rule between two segments, which this schema shape
 * deliberately cannot express — see the backlog.
 */
export const DEFAULT_CA_NAMING_SCHEMA: CaNamingSchema = {
  separator: "-",
  segments: [
    { name: "Number", kind: "regex", pattern: "CA\\d{3}" },
    {
      name: "Audience",
      kind: "enum",
      values: ["GLB", "ADM", "USR", "SVC", "GST", "IDP", "WLI"],
    },
    // AllApps, O365, AdminPortals, SecurityInfoReg, AuthCtx<Purpose>
    // and any PascalCase app name all satisfy this.
    { name: "Resource", kind: "regex", pattern: "[A-Z][A-Za-z0-9]*" },
    {
      name: "Platform",
      kind: "enum",
      values: ["AnyOS", "Win", "macOS", "iOS", "Android", "Linux"],
    },
    {
      name: "Client",
      kind: "enum",
      values: ["AnyCli", "ModernClient", "Browser", "Legacy"],
    },
    {
      name: "Location",
      kind: "enum",
      values: ["AnyLoc", "TrustedLocation", "UntrustedLocation"],
    },
    {
      name: "Control",
      kind: "enum",
      role: "control",
      values: [
        { value: "ReqMFA", implies: "grant" },
        { value: "ReqPhishResistantMFA", implies: "grant" },
        { value: "ReqBootstrapStrength", implies: "grant" },
        { value: "ReqPasswordlessMFA", implies: "grant" },
        { value: "ReqCompliant", implies: "grant" },
        { value: "ReqHybridJoined", implies: "grant" },
        { value: "ReqCompliantOrHybrid", implies: "grant" },
        { value: "Block", implies: "grant" },
        { value: "SignInFreq", implies: "session" },
        { value: "SignInFreqEveryTime", implies: "session" },
        { value: "PersistBrowserNever", implies: "session" },
        { value: "CAE", implies: "session" },
        { value: "AppEnforcedRestrictions", implies: "session" },
      ],
    },
  ],
};

/** The literal value of an allowlist entry, whichever form it uses. */
function valueOf(entry: CaNamingEnumValue): string {
  return typeof entry === "string" ? entry : entry.value;
}

/**
 * Which control block this segment value promises, or null when the
 * segment is not the control axis or the value carries no promise.
 */
function impliedControl(
  segment: CaNamingSegment,
  value: string,
): CaControlKind | null {
  if (segment.role !== "control") return null;
  const match = segment.values?.find((v) => valueOf(v) === value);
  return match && typeof match !== "string" ? match.implies : null;
}

/**
 * Test one segment value. Returns a message on failure, null on pass.
 *
 * A malformed `pattern` in an admin-edited schema reports itself rather
 * than throwing — an unusable schema must not take the whole verify
 * down with it.
 */
function checkSegmentValue(
  segment: CaNamingSegment,
  value: string,
): string | null {
  if (segment.kind === "enum") {
    const allowed = (segment.values ?? []).map(valueOf);
    if (allowed.includes(value)) return null;
    return `"${value}" is not an allowed ${segment.name}. Expected one of: ${allowed.join(", ")}`;
  }

  let regex: RegExp;
  try {
    // Anchored here so a schema author cannot accidentally write a
    // pattern that matches a substring and passes everything.
    regex = new RegExp(`^(?:${segment.pattern ?? ""})$`);
  } catch {
    return `The ${segment.name} pattern in this schema is not a valid regular expression. Fix the naming schema.`;
  }
  if (regex.test(value)) return null;
  return `"${value}" does not match the expected ${segment.name} pattern (${segment.pattern}).`;
}

/**
 * Validate a policy display name against a schema, positionally.
 *
 * Every segment present is checked even when the count is wrong, so the
 * admin sees all the problems at once rather than fixing them one
 * rename at a time.
 */
export function parseCaPolicyName(
  displayName: string,
  schema: CaNamingSchema = DEFAULT_CA_NAMING_SCHEMA,
): ParsedCaPolicyName {
  const violations: CaNamingViolation[] = [];
  const segments: Record<string, string> = {};
  let promisedControl: CaControlKind | null = null;

  const parts = displayName.split(schema.separator);
  if (parts.length !== schema.segments.length) {
    violations.push({
      segment: null,
      message: `Expected ${schema.segments.length} segments separated by "${schema.separator}", found ${parts.length}.`,
    });
  }

  schema.segments.forEach((segment, index) => {
    const value = parts[index];
    if (value === undefined) return; // shorter than the schema — already reported above
    segments[segment.name] = value;
    const problem = checkSegmentValue(segment, value);
    if (problem) {
      violations.push({ segment: segment.name, message: problem });
      return;
    }
    promisedControl = impliedControl(segment, value) ?? promisedControl;
  });

  return { valid: violations.length === 0, segments, promisedControl, violations };
}

/**
 * Validate a policy's name AND check that the policy body delivers what
 * the name promises.
 *
 * The convention behind `role: "control"` is "exactly one control per
 * policy" — so a name promising a grant control must carry grant
 * controls and no session controls, and vice versa. Both directions are
 * checked: a policy that quietly grew a second control block is as much
 * a naming defect as one that never had the first.
 *
 * A schema with no control segment skips this entirely, which is how a
 * tenant that deliberately combines grant and session controls in one
 * policy opts out.
 */
export function checkCaPolicyNaming(
  policy: CaPolicy,
  schema: CaNamingSchema = DEFAULT_CA_NAMING_SCHEMA,
): ParsedCaPolicyName {
  const parsed = parseCaPolicyName(policy.displayName, schema);
  if (!parsed.promisedControl) return parsed;

  const hasGrant = policy.grantControls != null;
  const hasSession = policy.sessionControls != null;
  const promised = parsed.promisedControl;
  const present = promised === "grant" ? hasGrant : hasSession;
  const other = promised === "grant" ? hasSession : hasGrant;
  const otherName = promised === "grant" ? "session" : "grant";

  const violations = [...parsed.violations];
  if (!present) {
    violations.push({
      segment: null,
      message: `The name promises a ${promised} control, but the policy has no ${promised} controls.`,
    });
  }
  if (other) {
    violations.push({
      segment: null,
      message: `The name promises only a ${promised} control, but the policy also carries ${otherName} controls. Split it into a policy pair.`,
    });
  }

  return { ...parsed, valid: violations.length === 0, violations };
}
