import type { AzureLevel, Tier } from "@/lib/tiering/rules/types";

export type { Tier };

/** Human-readable tier labels for display in the UI */
export const TIER_LABEL: Record<Tier, string> = {
  t0: "T0 — Path to Global Admin",
  t1: "T1 — Privileged, no path to Global Admin of its own",
  t2: "T2 — Limited or read-only",
};

/** Short tier labels without the plane description */
export const TIER_LABEL_SHORT: Record<Tier, string> = {
  t0: "T0",
  t1: "T1",
  t2: "T2",
};

/** Tier descriptions for tooltips and Role Classification, in IDemFlow's own words (ADRs 0010, 0012). */
export const TIER_DESCRIPTION: Record<Tier, string> = {
  t0: "Reaches Global Administrator, or equal control of the tenant, on its own in any tenant: by granting roles, taking over privileged accounts, impersonating privileged workload identities, federating sign-in, or locking out or bypassing sign-in for the whole tenant.",
  t1: "Writes to Entra ID or to a Microsoft 365 or Azure service, or reads sensitive data, with no path to Global Administrator of its own. A path that needs something in the tenant first, such as a group that is not role-assignable holding Azure rights that control access or take over an identity, is a risk to remove, not a reason for T0.",
  t2: "Administers a narrow feature or only reads, with no write path to identities, policies or admin devices.",
};

/** Badge background + text color per tier (light and dark mode) */
export const TIER_BADGE: Record<Tier, string> = {
  t0: "bg-red-100 text-red-800 border-red-300 dark:bg-red-900/30 dark:text-red-300 dark:border-red-700",
  t1: "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700",
  t2: "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-700",
};

/** Left-border stripe color per tier (used on cards) */
export const TIER_BORDER: Record<Tier, string> = {
  t0: "border-l-red-500",
  t1: "border-l-amber-500",
  t2: "border-l-blue-500",
};

/** Warning banner styles for confirmation dialogs on tiered resources */
export const TIER_WARNING: Record<Tier, string> = {
  t0: "bg-red-50 border-red-200 text-red-800 dark:bg-red-900/20 dark:border-red-800 dark:text-red-300",
  t1: "bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-300",
  t2: "bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300",
};

/** Privilege order, most privileged first. */
const TIER_ORDER: readonly Tier[] = ["t0", "t1", "t2"];

/**
 * The most privileged tier in a list, ignoring unclassified entries.
 *
 * One definition so a "highest tier" shown anywhere in the product means the
 * same thing — whether it summarises directory roles, owned applications, or
 * both together.
 */
export function highestTier(tiers: readonly (Tier | null)[]): Tier | null {
  return TIER_ORDER.find((t) => tiers.includes(t)) ?? null;
}

/** Azure level labels: IDemFlow's own three levels, never mapped onto T0–T2 (ADR 0018). "Level", never "Tier". */
export const AZURE_LEVEL_LABEL: Record<AzureLevel, string> = {
  "0": "Azure Level 0 · controls access",
  "1": "Azure Level 1 · operates the workload",
  "2": "Azure Level 2 · reads metadata",
};

/** Azure level descriptions for tooltips (ADR 0018); all relative to the assignment's scope. */
export const AZURE_LEVEL_DESCRIPTION: Record<AzureLevel, string> = {
  "0": "Grants or changes rights at its scope on its own, and so controls the scope completely.",
  "1": "Changes resources, runs code on them, or reads secrets, keys or data, but grants no rights. It reaches more only through something in the tenant, such as a managed identity in its scope with rights beyond it.",
  "2": "Reads configuration only, without secrets or data.",
};

/** Azure level badge colours: Level 0 red, Level 1 amber, Level 2 blue. */
export const AZURE_LEVEL_BADGE: Record<AzureLevel, string> = {
  "0": TIER_BADGE.t0,
  "1": TIER_BADGE.t1,
  "2": TIER_BADGE.t2,
};

/** Text for a role or permission IDemFlow's tier data does not classify. */
export const TIER_UNCLASSIFIED_LABEL = "Unclassified";

/** Text for a tier whose input could not be read — never shown as "none" or as T2. */
export const TIER_UNKNOWN_LABEL = "Unknown";

/** One text for a T0–T2 tier in tables, exports and mails: "T0", "Unclassified" or "Unknown". */
export function tierText(tier: Tier | null | undefined): string {
  if (tier === undefined) return TIER_UNKNOWN_LABEL;
  return tier === null ? TIER_UNCLASSIFIED_LABEL : TIER_LABEL_SHORT[tier];
}

/** One text for an Azure level: "Azure Level 0 · controls access" or "Unclassified". */
export function azureLevelText(level: AzureLevel | null): string {
  return level === null ? TIER_UNCLASSIFIED_LABEL : AZURE_LEVEL_LABEL[level];
}

/**
 * Sort rank of a T0–T2 tier, so tier columns sort by privilege rather than by label
 * text (decision 95): T0, T1, T2, then Unclassified, and Unknown last.
 */
export function tierRank(tier: Tier | null | undefined): number {
  if (tier === undefined) return TIER_ORDER.length + 1;
  return tier === null ? TIER_ORDER.length : TIER_ORDER.indexOf(tier);
}

/** Sort rank of an Azure level on its own scale: Level 0 to 2, then Unclassified. */
export function azureLevelRank(level: AzureLevel | null): number {
  return level === null ? 3 : Number(level);
}
