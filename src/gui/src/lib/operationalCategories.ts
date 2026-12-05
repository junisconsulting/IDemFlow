/**
 * Operational categories for automations.
 *
 * A **curated enum** rather than free-text tags: in a multi-admin tenant
 * free tags drift rapidly ("Lifecycle" vs "Life Cycle" vs "lifecycle")
 * and the intent is lost within weeks. The five defaults below cover the
 * vast majority of governance automations identity admins deploy, and a
 * fixed set means the filter toolbar and future "group by category"
 * view can assume a stable vocabulary.
 *
 * Intentionally **Single-Select per automation**: multi-tag hygiene is
 * something nobody actually maintains in practice. Forcing one
 * category keeps the mental model sharp — if an automation truly
 * spans two domains, name it for the *primary* intent.
 *
 * Adding a category in the future: add the key here and a label.
 * Do not add customer-specific one-off categories — those belong in a
 * description or a future tag system.
 */

/** Operational category keys — lives as a tagged string union so
 *  typescript catches typos at compile time. */
export type OperationalCategory =
  | "lifecycle"
  | "monitoring"
  | "hygiene"
  | "compliance"
  | "provisioning";

/** Stable iteration order used in the filter toolbar and the Select
 *  widget. Keep this alphabetical-ish by likelihood so the most
 *  common admin use case lives at the top.
 */
export const OPERATIONAL_CATEGORY_ORDER: readonly OperationalCategory[] = [
  "lifecycle",
  "monitoring",
  "hygiene",
  "compliance",
  "provisioning",
] as const;

/** Human-readable labels. Intentionally one-word English so they fit
 *  as inline badges next to automation names without wrapping. */
export const OPERATIONAL_CATEGORY_LABEL: Record<OperationalCategory, string> = {
  lifecycle: "Lifecycle",
  monitoring: "Monitoring",
  hygiene: "Hygiene",
  compliance: "Compliance",
  provisioning: "Provisioning",
};

/** Short description for tooltips / help-text in the deploy dialog. */
export const OPERATIONAL_CATEGORY_DESCRIPTION: Record<OperationalCategory, string> = {
  lifecycle:
    "Birth-to-death automation of an identity or resource: create, modify, retire.",
  monitoring:
    "Detection and notification only — surfaces state without changing it. Inactivity alerts, drift reports, expiry warnings.",
  hygiene:
    "Cleanup of stale, orphaned, or expired objects. Directory hygiene, credential pruning, session revocation.",
  compliance:
    "Attestation, access reviews, tiering checks — regulatory or policy-driven evidence gathering.",
  provisioning:
    "Onboarding and bulk creation: invitations, admin account provisioning, group bootstrap.",
};

/** Type guard for runtime-provided strings (e.g. from the URL or JSON). */
function isOperationalCategory(
  value: unknown
): value is OperationalCategory {
  return (
    typeof value === "string" &&
    (OPERATIONAL_CATEGORY_ORDER as readonly string[]).includes(value)
  );
}

/**
 * Normalise the various shapes stored-in-JSON can take (singular
 * string, stray non-enum values, missing field entirely) into one
 * validated `OperationalCategory`.
 *
 * Falls back to "monitoring" when nothing valid is present (safer than
 * "hygiene", which implies destructive intent), so the UI never shows a
 * row without a category label in the sticky first column.
 */
export function resolveOperationalCategory(
  automation: { operationalCategory?: unknown }
): OperationalCategory {
  const singular = automation.operationalCategory;
  return isOperationalCategory(singular) ? singular : "monitoring";
}
