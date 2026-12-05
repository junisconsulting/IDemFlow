/**
 * Conditional Access governance — types for the checks that replaced the
 * former "10 expected EAM policies" baseline.
 *
 * The old baseline verified that a policy whose displayName contained a
 * token like `CA-T0-001` existed and carried the expected `state`. It
 * compared nothing else, so a policy with no grant controls at all
 * passed. CA policy bodies carry tenant-specific GUIDs and the split
 * between "one check per policy" and "everything in one policy" is a
 * free design decision, so a product-wide recommendation cannot exist
 * here. Instead the admin supplies the desired state and IDemFlow
 * verifies the tenant against it, read-only.
 *
 * Three independent checks, each backed by its own aggregate baseline
 * resource so they can carry different severities:
 *   - naming      — every policy name follows the tenant's schema
 *   - break-glass — every declared break-glass account is excluded
 *                   from every policy
 *   - snapshot    — the live policies match the uploaded export
 */

/**
 * Which control block a policy name promises. Derived from the value of
 * the segment marked `role: "control"`, and cross-checked against the
 * policy body: a name ending in `ReqMFA` that carries only
 * `sessionControls` is a real governance defect — the name tells an
 * admin the policy enforces something it does not.
 */
export type CaControlKind = "grant" | "session";

/**
 * One allowed value of an enum segment. The object form exists so the
 * control segment can declare which control block each value promises;
 * every other segment uses the plain string form.
 */
export type CaNamingEnumValue = string | { value: string; implies: CaControlKind };

/**
 * One segment of a policy name, in schema order.
 *
 * `enum` pins the segment to an allowlist — that is where the checking
 * power is. `regex` exists because some axes are genuinely open: the
 * IDemFlow default schema allows any PascalCase application name in the
 * resource position, so that axis can only be shape-checked.
 */
export interface CaNamingSegment {
  /** Axis name, shown in the violation message (e.g. "Platform") */
  name: string;
  kind: "enum" | "regex";
  /** Allowed values — `enum` only */
  values?: readonly CaNamingEnumValue[];
  /** Anchored automatically; do not include ^ or $ — `regex` only */
  pattern?: string;
  /**
   * Marks the segment whose value promises a control block. Only one
   * segment may carry it; values must then use the object form.
   */
  role?: "control";
}

/** A tenant's full policy-naming convention */
export interface CaNamingSchema {
  /** Character between segments (the IDemFlow default schema uses "-") */
  separator: string;
  segments: readonly CaNamingSegment[];
}

/** One way a policy name failed its schema */
export interface CaNamingViolation {
  /**
   * Name of the segment that failed, or null when the failure is about
   * the name as a whole (wrong segment count) or about the mismatch
   * between the name and the policy body.
   */
  segment: string | null;
  /** Plain-language sentence — the admin reads this, not a code */
  message: string;
}

/**
 * Result of checking one policy name. `segments` holds only the values
 * that could be positionally read, so a name with too few segments
 * still reports what it did parse.
 */
export interface ParsedCaPolicyName {
  valid: boolean;
  /** Segment name → value, for the segments present in the name */
  segments: Record<string, string>;
  /** Which control block the name promises, when determinable */
  promisedControl: CaControlKind | null;
  violations: CaNamingViolation[];
}

// ── Persisted configuration (ca-governance.json) ─────────────────

/**
 * The approved set of policies for one tenant.
 *
 * Stored already normalised (metadata keys stripped, string arrays
 * sorted) so a comparison never has to re-derive it, and so an admin
 * reading the file sees the same shape the diff works on.
 */
export interface CaPolicySnapshot {
  /** ISO timestamp of the upload — shown as "captured on …" */
  capturedAt: string;
  /** `SnapshotEntry`s (lib/eam/caSnapshot.ts): `{ id, displayName, policy }`, the policy normalised */
  policies: Record<string, unknown>[];
}

/**
 * Everything an admin configured for one tenant. Every key is optional:
 * a check whose input is missing reports "not configured" rather than
 * inventing findings.
 */
export interface CaTenantGovernance {
  /** Object ids declared as break-glass accounts */
  breakGlassUserIds?: string[];
  /**
   * The naming schema the checks run against.
   *
   * NOT persisted per tenant: `useCaGovernance` mixes it in from the
   * instance-wide Settings (Governance → Naming Conventions) before the
   * injector writes it into `resource.desired`. It lives on this type
   * because that is the shape the injector consumes, not because the
   * store holds it — several tenants of one organization share a convention,
   * and a per-tenant copy would let them drift apart silently.
   */
  namingSchema?: CaNamingSchema;
  snapshot?: CaPolicySnapshot;
  /**
   * Set while this instance's CA governance store is not read (still reading,
   * or refused): the sentence every CA check reports instead of running.
   * NOT persisted — `useCaGovernance` sets it in place of the stored keys, so
   * an unread store never reads as "not configured" (unknown is never none).
   */
  unreadable?: string;
}

/**
 * The whole store. Tenant-keyed because snapshot GUIDs and break-glass
 * account ids exist in exactly one directory — see useCaGovernance.
 */
export interface CaGovernanceEnvelope {
  version: number;
  tenants: Record<string, CaTenantGovernance>;
}
