/**
 * Governance signal classification for directory groups.
 *
 * Turns the raw facts the Groups page collects about a group (list-call
 * properties plus the batched member/owner enrichment) into an ordered list
 * of governance signals ("empty", "ownerless", …). The UI renders them as
 * badges; a future cleanup automation can reuse the same rule set. Kept pure
 * so every rule and threshold is testable without Graph.
 *
 * A signal is only asserted when its underlying datum is KNOWN: while the
 * member/owner enrichment is still pending (undefined) or failed (null), the
 * group gets no "empty" / "ownerless" / "stale" verdict rather than a wrong
 * one.
 */

/** Stable signal identifiers — used for filtering and automation rules */
export type GroupSignalId =
  | "empty"
  | "ownerless"
  | "no-description"
  | "dynamic-rule-paused"
  | "public-m365"
  | "license-errors"
  | "expiring-soon"
  | "synced"
  | "stale";

/** Severity tone driving badge color and output ordering */
export type GroupSignalTone = "critical" | "warning" | "info";

/** One governance finding on a group */
export interface GroupSignal {
  id: GroupSignalId;
  /** Short badge text (may vary per instance, e.g. "Expired" vs "Expires soon") */
  label: string;
  tone: GroupSignalTone;
  /** One admin-facing sentence explaining the finding */
  detail: string;
}

/** An empty group older than this counts as stale (cleanup candidate) */
export const STALE_EMPTY_AGE_DAYS = 90;

/** Groups expiring within this window (or already expired) are flagged */
export const EXPIRY_WARNING_DAYS = 30;

/** Badge background + text color per tone (light and dark mode) — TIER_BADGE precedent */
export const SIGNAL_TONE_BADGE: Record<GroupSignalTone, string> = {
  critical:
    "bg-red-100 text-red-800 border-red-300 dark:bg-red-900/30 dark:text-red-300 dark:border-red-700",
  warning:
    "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700",
  info: "bg-zinc-100 text-zinc-700 border-zinc-300 dark:bg-zinc-800/60 dark:text-zinc-300 dark:border-zinc-600",
};

/** The facts the classification reads off a group. All optional — Graph omits and nullifies. */
export interface GroupSignalInput {
  description?: string | null;
  createdDateTime?: string | null;
  groupTypes?: string[] | null;
  visibility?: string | null;
  membershipRuleProcessingState?: string | null;
  expirationDateTime?: string | null;
  onPremisesSyncEnabled?: boolean | null;
  /** Direct member count from enrichment — undefined (pending) / null (failed) = unknown, no verdict */
  memberCount?: number | null;
  /** Owner count from enrichment — undefined (pending) / null (failed) = unknown, no verdict */
  ownerCount?: number | null;
  /** True when the tenant-wide hasMembersWithLicenseErrors query flagged this group */
  hasLicenseErrors?: boolean;
}

const MS_PER_DAY = 86_400_000;

/** Parse an ISO timestamp, returning null for absent or unparseable values */
function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Compute the ordered governance signals for one group.
 *
 * Output is ordered critical → warning → info; within a tone the order is
 * fixed by rule declaration so badge rows render stably. `now` is injectable
 * for tests; production callers omit it.
 */
export function computeGroupSignals(
  input: GroupSignalInput,
  now: Date = new Date()
): GroupSignal[] {
  const critical: GroupSignal[] = [];
  const warning: GroupSignal[] = [];
  const info: GroupSignal[] = [];

  // ── Critical: silently broken state ─────────────────────────────────
  if (input.membershipRuleProcessingState === "Paused") {
    critical.push({
      id: "dynamic-rule-paused",
      label: "Rule paused",
      tone: "critical",
      detail:
        "Dynamic membership processing is paused — memberships silently drift until the rule is resumed.",
    });
  }
  if (input.hasLicenseErrors) {
    critical.push({
      id: "license-errors",
      label: "License errors",
      tone: "critical",
      detail:
        "Group-based licensing failed for at least one member (for example, not enough licenses available).",
    });
  }

  // ── Warning: governance gaps ────────────────────────────────────────
  if (input.ownerCount === 0) {
    warning.push({
      id: "ownerless",
      label: "No owner",
      tone: "warning",
      detail:
        "No owner is assigned — nobody is accountable for this group and access reviews have no reviewer.",
    });
  }

  const isEmpty = input.memberCount === 0;
  if (isEmpty) {
    warning.push({
      id: "empty",
      label: "Empty",
      tone: "warning",
      detail: "The group has no members.",
    });
  }

  // Stale = empty AND old. Both facts must be known; an empty group created
  // last week is normal provisioning, not staleness.
  const created = parseDate(input.createdDateTime);
  if (
    isEmpty &&
    created &&
    now.getTime() - created.getTime() > STALE_EMPTY_AGE_DAYS * MS_PER_DAY
  ) {
    warning.push({
      id: "stale",
      label: "Stale",
      tone: "warning",
      detail: `Empty and older than ${STALE_EMPTY_AGE_DAYS} days — likely a leftover, candidate for cleanup.`,
    });
  }

  const expires = parseDate(input.expirationDateTime);
  if (expires) {
    const msLeft = expires.getTime() - now.getTime();
    if (msLeft <= EXPIRY_WARNING_DAYS * MS_PER_DAY) {
      const expired = msLeft < 0;
      warning.push({
        id: "expiring-soon",
        label: expired ? "Expired" : "Expires soon",
        tone: "warning",
        detail: expired
          ? `The group's lifecycle expiration date (${expires.toLocaleDateString()}) has passed — it will be deleted unless renewed.`
          : `The group expires on ${expires.toLocaleDateString()} unless renewed.`,
      });
    }
  }

  if (input.visibility === "Public" && input.groupTypes?.includes("Unified")) {
    warning.push({
      id: "public-m365",
      label: "Public",
      tone: "warning",
      detail:
        "Public Microsoft 365 group — anyone in the organization can join and read its content.",
    });
  }

  if (!input.description?.trim()) {
    warning.push({
      id: "no-description",
      label: "No description",
      tone: "warning",
      detail:
        "The description is empty — it is a mandatory field for every group in this tenant's convention.",
    });
  }

  // ── Info: facts worth seeing, not violations ────────────────────────
  if (input.onPremisesSyncEnabled) {
    info.push({
      id: "synced",
      label: "Synced",
      tone: "info",
      detail:
        "Synchronized from on-premises Active Directory — membership and properties cannot be changed in the cloud.",
    });
  }

  return [...critical, ...warning, ...info];
}
