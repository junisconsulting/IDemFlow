/**
 * Configuration Management types — direct Microsoft Graph drift detection
 * and apply.
 *
 * This module replaces the former `types/tcm.ts`. The TCM
 * (Tenant Configuration Management) integration has been removed in
 * favor of direct Graph reads/writes. There is no TCM service principal,
 * snapshot, or monitor object type any more.
 */

// ── Drift primitives (engine-agnostic) ─────────────────────────

/** A single property-level delta between current and desired state */
export interface DriftedProperty {
  /**
   * Dotted path identifying the property location, e.g.
   * `defaultUserRolePermissions.allowedToCreateApps`. Built by the diff
   * engine in lib/baselines/baselineDiff.ts.
   */
  propertyName: string;
  /** Live value as observed during the verify GET */
  currentValue: unknown;
  /** Value declared in the baseline template */
  desiredValue: unknown;
  /**
   * Plain-language explanation the values alone do not carry (e.g. "applies
   * only to apps created after …"). Shown by the diff viewer; derived from
   * the live value, so it is not part of the drift report's fingerprint.
   */
  note?: string;
}

/**
 * Severity computed locally — Microsoft does not assign one. Reflects this
 * tool's tiering philosophy and its own risk model. See
 * lib/baselines/driftSeverity.ts for the rule set.
 */
export type DriftSeverity = "critical" | "high" | "medium" | "low";

/** Tier impact derived from the drifted resource type + property */
export type TierImpact = "T0" | "T1" | "T2" | "unscored";

// ── Opinionated Baselines & Postures ───────────────────────────

/** External reference link shown on a baseline card */
export interface BaselineReference {
  label: string;
  url: string;
}

/**
 * Resource kind — drives how verify locates and how apply writes.
 *
 * - `singleton` (default): the resource lives at exactly one Graph
 *   endpoint. Verify = GET endpoint, diff against `desired`. Apply =
 *   PATCH endpoint with the buildPatchBody output. Used by every
 *   tenant-wide config baseline (authorizationPolicy, auth methods,
 *   external collab, ...).
 *
 * - `aggregate-tier-compliance`: a synthetic resource that does NOT
 *   map 1:1 to a Graph endpoint. Verify runs a custom multi-fetch
 *   evaluator (see `aggregateCheck` below) and emits a single
 *   per-tier verdict. Apply is never wired through the engine —
 *   remediation lives on the dedicated domain page (e.g. /tiering/pim
 *   for PIM tier compliance). Used by PIM tier compliance and the
 *   Conditional Access governance checks.
 *   Aggregate resources MUST omit `writeScopes` and SHOULD omit
 *   `desired` (the diff is computed by the evaluator).
 */
export type BaselineResourceKind = "singleton" | "aggregate-tier-compliance";

/**
 * Discriminator for `aggregate-tier-compliance` resources. The verify
 * dispatcher routes by `type` to a hardcoded evaluator; the remaining
 * field selects which slice of data that evaluator compares against.
 *
 * Adding a new aggregate evaluator is intentionally a code change
 * rather than a data change so the engine can audit which checks ship.
 *
 * A discriminated union rather than one optional-field interface: a
 * `ca-governance` check has no tier, and leaving `tier` optional would
 * let `resourceKey` build `…::undefined` for every CA resource — which
 * would collide all three onto one key.
 */
export type BaselineAggregateCheck =
  | { type: "pim-tier"; tier: "t0" | "t1" | "t2" }
  | { type: "ca-governance"; check: CaGovernanceCheck };

/**
 * Which Conditional Access governance check one aggregate resource
 * runs. Split into three resources rather than one so each can carry
 * its own severity: a missing break-glass exclusion risks lock-out,
 * while a naming deviation is cosmetic.
 */
export type CaGovernanceCheck = "naming" | "break-glass" | "snapshot";

/**
 * An IDemFlow comparison rule that replaces the generic diff for one
 * singleton (lib/baselines/appPolicyComparison.ts, groupSettings.ts). The resource stays an
 * overridable singleton; only how `desired` is compared with the live body
 * changes. A code change, like the aggregate evaluators, so the engine can
 * audit which rules ship.
 */
export type BaselineComparison = "app-management-policy" | "user-consent" | "group-settings";

/**
 * One resource in an opinionated baseline — Microsoft Graph native shape
 * (camelCase, nested, no schema translation).
 */
export interface BaselineResource {
  /** Human-readable label for the catalog UI and verify result rows */
  displayName: string;
  /**
   * Relative Microsoft Graph endpoint, the GET + PATCH target of a
   * `singleton`. Examples:
   *   - "/policies/authorizationPolicy"
   *   - "/policies/authenticationStrengthPolicies/00000000-0000-0000-0000-000000000004"
   *   - "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Fido2"
   *
   * Aggregate resources carry it as documentation only (the Drift
   * Overview prints it as "GET …"); their evaluator reads on its own.
   */
  graphEndpoint: string;
  /** Resource kind. Defaults to `singleton` when omitted. */
  kind?: BaselineResourceKind;
  /**
   * Required when `kind === "aggregate-tier-compliance"`. Selects the
   * evaluator (and its slice of data) that runs during verify.
   */
  aggregateCheck?: BaselineAggregateCheck;
  /**
   * Read and PATCH `graphEndpoint` on Graph beta instead of v1.0 (the session's
   * cloud in the browser, the global cloud in the backend). The endpoint
   * itself stays relative: it is the override, resource and fingerprint key.
   */
  beta?: true;
  /**
   * The Entra ID licence the setting needs. A tenant without it can read the
   * setting but not change it, so verify checks the tenant's plans first and,
   * without the licence, reports the resource as not available instead of
   * reading it.
   */
  requiresLicense?: "P1" | "P2";
  /**
   * Compare with an IDemFlow rule instead of the generic diff. Such a
   * resource is a tenant singleton that always exists, so a 404 is a read
   * error, never "missing".
   */
  comparison?: BaselineComparison;
  /**
   * Top-level properties Graph answers with `null` while they are unset, with
   * the default Microsoft documents for them. Verify compares such a `null` as
   * that default; a property that is absent from the answer stays drift.
   */
  nullMeans?: Record<string, unknown>;
  /** Delegated read scopes required for the verify GET */
  readScopes: string[];
  /**
   * Delegated write scopes required for the apply PATCH. Omit for
   * verify-only resources (e.g. built-in authenticationStrengthPolicy
   * objects, which Microsoft Graph rejects PATCH on).
   */
  writeScopes?: string[];
  /**
   * Microsoft-defined resource type identifier
   * (e.g. "microsoft.entra.authorizationPolicy"). Used ONLY by the
   * severity rule lookup in lib/baselines/driftSeverity.ts — never sent
   * to any Microsoft API.
   */
  resourceType: string;
  /**
   * Polymorphic-type discriminator that Microsoft Graph requires in
   * PATCH bodies for endpoints whose parent collection is polymorphic
   * (e.g. authenticationMethodConfigurations, where each member is
   * one of FIDO2, SMS, TAP, …). Format: `#microsoft.graph.<typeName>`.
   *
   * Omit for endpoints that are NOT polymorphic — e.g.
   * `/policies/authorizationPolicy` and `/policies/crossTenantAccessPolicy/default`
   * each have a single concrete type, so Graph rejects the
   * discriminator if sent.
   *
   * The apply pipeline injects this verbatim as `@odata.type` on the
   * PATCH body. Verify ignores it — diff walks `desired` only, and
   * `desired` deliberately doesn't carry the discriminator.
   */
  odataType?: string;
  /**
   * Optional deep-link to the corresponding settings blade in the
   * entra.microsoft.com admin portal. Microsoft does not document
   * stable per-property anchors, so this points to the closest
   * relevant blade — admins find the specific setting from there.
   */
  portalUrl?: string;
  /** Desired state in MS Graph schema (camelCase, nested) */
  desired: Record<string, unknown>;
}

/**
 * One opinionated posture — a curated "this is what good looks like"
 * payload that the admin can verify (GET + diff against `desired`) and
 * apply (PATCH the desired values).
 *
 * Multiple postures live inside a `BaselineCategory`; the admin picks
 * one as the active posture per category. Active selection is persisted
 * server-side in posture-overrides.json (see useActivePostures).
 */
export interface BaselinePosture {
  /** Stable URL-safe id, unique within a category */
  id: string;
  /** Short label shown on the card and as the default monitor name */
  displayName: string;
  /** One- or two-sentence summary of what the posture enforces */
  summary: string;
  /**
   * Style label that informs the admin about the posture's
   * trade-offs. `restrictive` favors security over productivity,
   * `balanced` strikes a middle ground, `permissive` accepts higher
   * risk in exchange for fewer friction points (e.g. Microsoft factory
   * defaults).
   */
  style: "restrictive" | "balanced" | "permissive";
  /**
   * Longer rationale shown in the verify dialog. Explains why each
   * declared property is set the way it is; lets admins challenge the
   * choices rather than blindly trust them.
   */
  rationale: string;
  /** External references (Microsoft Learn, etc.) */
  references: BaselineReference[];
  /** Resources covered by this posture — verified and applied directly via Graph */
  resources: BaselineResource[];
}

/**
 * A category groups together the postures that are mutually exclusive
 * (you pick one posture per category as your active choice). Categories
 * mirror Microsoft's logical settings groupings (Conditional Access,
 * Auth Methods, External Collab, Identity Governance, Directory).
 */
export interface BaselineCategory {
  /** Stable URL-safe id, used as the map key for active-posture persistence */
  id: string;
  /** Human-readable label */
  displayName: string;
  /** One-line description of what the category covers */
  summary: string;
  /** Tier classification, drives the visual hierarchy on the card */
  tier: "T0" | "T1" | "T2";
  /**
   * Lucide icon name. Stored as string instead of LucideIcon so this
   * type stays a pure data model (no React imports in types/).
   */
  icon: string;
  /** Postures shipped with this category. Ordered by recommendation. */
  postures: BaselinePosture[];
  /**
   * Default posture id — used when no admin-selection is persisted yet.
   * Must match an `id` in `postures`.
   */
  defaultPostureId: string;
}

/** Per-resource result of a verify run */
export interface BaselineResourceVerifyResult {
  resource: BaselineResource;
  /**
   * - `matches` — every declared property of `desired` matches the live state
   * - `drifts` — at least one property diverges
   * - `missing` — Graph returned 404 (resource doesn't exist in this tenant)
   * - `error` — fetch or parse failure (network, permissions, …)
   */
  status: "matches" | "drifts" | "missing" | "error";
  driftedProperties: DriftedProperty[];
  /** Mapped error message (only when status is `error`) */
  errorMessage?: string;
  /**
   * Set on an `error` whose cause is the tenant's licence: Graph refused the
   * read for it, or the resource's `requiresLicense` is missing from the
   * tenant's plans. The resource is not available here: it counts neither as
   * a drift nor as an error anywhere.
   */
  licenseRequired?: "P1" | "P2";
  /**
   * The live Graph state this verify read, kept for the config export:
   * the singleton body (`null` when it does not exist), or what an
   * aggregate check compared (the CA policy list, a PIM tier's raw role
   * policies). Absent when the read failed. It is
   * tenant configuration: never persist, log or mail it.
   */
  actual?: unknown;
}

/** Aggregated verify result for an entire posture */
export interface BaselineVerifyResult {
  /** The posture the verify ran against */
  posture: BaselinePosture;
  /** The category the posture belongs to (joined for UI grouping) */
  category: BaselineCategory;
  resources: BaselineResourceVerifyResult[];
  /** Sum of drifted properties across all resources */
  totalDriftedProperties: number;
  /** Count of resources that ended in `error` status, not counting those the licence makes unavailable */
  errorCount: number;
  /** Timestamp at which the verify ran (ISO-8601) */
  verifiedAt: string;
}

/** Per-resource result of an apply run */
export interface BaselineResourceApplyResult {
  resource: BaselineResource;
  /**
   * - `applied`  — PATCH succeeded; the listed properties are now at desired
   * - `skipped`  — resource is read-only (no writeScopes) or had no drift
   * - `failed`   — PATCH failed; errorMessage explains why
   */
  outcome: "applied" | "skipped" | "failed";
  /** Drifted property names that were sent in the PATCH body */
  appliedProperties: string[];
  /** Mapped error message (only when outcome is `failed`) */
  errorMessage?: string;
  /** Reason a resource was skipped (e.g. "read-only built-in") */
  skipReason?: string;
}

/** Aggregated apply result for an entire posture */
export interface BaselineApplyResult {
  posture: BaselinePosture;
  category: BaselineCategory;
  resources: BaselineResourceApplyResult[];
  /** Total drifted properties across all `applied` resources */
  appliedCount: number;
  /** Resources that errored during PATCH */
  errorCount: number;
  /** Resources that were skipped */
  skippedCount: number;
  /** Timestamp at which the apply ran (ISO-8601) */
  appliedAt: string;
}
