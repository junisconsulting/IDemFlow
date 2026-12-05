// Utilities for formatting dates and computing relative time labels

/**
 * Shape of the Graph `user.signInActivity` property we care about for
 * lifecycle decisions. Both fields are independent — a user can have a
 * recent non-interactive sign-in without any matching interactive one
 * (and vice versa) depending on how they engage with the tenant.
 */
interface SignInActivityLike {
  lastSignInDateTime: string | null;
  lastNonInteractiveSignInDateTime: string | null;
}

/**
 * Returns the most recent sign-in timestamp across BOTH interactive and
 * non-interactive activity. This is the correct metric for user lifecycle
 * decisions — Microsoft's own guidance for inactive-user detection (and
 * the "inactive guest access review" feature) is to treat a user as active
 * as long as EITHER signal is recent.
 *
 * Why: a guest user who was invited to a Teams channel and whose Teams
 * client silently refreshes tokens is actively engaged with the tenant,
 * even if they never "interactively" signed in. Using lastSignInDateTime
 * alone produces false positives on such users and gets them deactivated
 * by lifecycle automations that should have left them alone.
 *
 * Use this everywhere you display "last sign-in" for lifecycle purposes
 * or filter users by inactivity threshold. For security reports that
 * specifically want "last conscious user action" (e.g. privileged access
 * reviews), read `lastSignInDateTime` directly.
 */
export function getEffectiveLastSignIn(
  activity: SignInActivityLike | null | undefined
): string | null {
  if (!activity) return null;
  const interactive = activity.lastSignInDateTime;
  const nonInteractive = activity.lastNonInteractiveSignInDateTime;
  if (!interactive && !nonInteractive) return null;
  if (!interactive) return nonInteractive;
  if (!nonInteractive) return interactive;
  // Both present — pick the more recent one. String comparison is safe on
  // ISO 8601 timestamps, but we parse to handle edge cases with timezones
  // and potential future formatting drift.
  const iTime = new Date(interactive).getTime();
  const nTime = new Date(nonInteractive).getTime();
  if (isNaN(iTime)) return nonInteractive;
  if (isNaN(nTime)) return interactive;
  return iTime >= nTime ? interactive : nonInteractive;
}

/**
 * Format an ISO date string as a localized short date (e.g. "Mar 15, 2025").
 * Full timestamps only: a bare calendar day ("2026-10-16") is UTC midnight and
 * would show a day early west of UTC. Campaign days are UTC days (formatDay in
 * AppAttestationCampaignTab); date-range filter days are local days (fromLocalDay).
 */
export function formatDate(isoString: string | null | undefined): string {
  if (!isoString) return "Never";
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return "Invalid";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Format an ISO date string as a localized short date + 24h time
 * (e.g. "Mar 15, 2025, 14:32"). Full timestamps only, as formatDate. Used for precise audit timestamps
 * where relative time ("Today", "3 days ago") hides the actual run
 * time and makes it hard to correlate with incident timelines.
 */
export function formatDateTime(isoString: string | null | undefined): string {
  if (!isoString) return "Never";
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return "Invalid";
  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** Compute days elapsed since an ISO date string. Returns null if the date is empty. */
export function daysSince(isoString: string | null | undefined): number | null {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return null;
  const now = new Date();
  return Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Tailwind text-colour class for an age-based staleness signal, using the
 * same 90-day (amber) / 180-day (red) thresholds as the App Registration
 * "Last Usage" column.
 *
 * `null` days (no date on record) is treated as neutral, NOT red: absence
 * of data is not the same as "180 days stale". This matters most while a
 * history store is still warming up — colouring every unknown row red
 * would be misleading noise.
 */
export function getStalenessColorClass(days: number | null): string {
  if (days === null) return "text-muted-foreground";
  if (days > 180) return "text-red-600 font-medium";
  if (days > 90) return "text-amber-600 font-medium";
  return "text-muted-foreground";
}

/**
 * Format an ISO date string as relative time (e.g. "3 days ago", "2 months ago").
 * Returns "Never" for null/undefined values.
 */
export function formatRelativeTime(isoString: string | null | undefined): string {
  const days = daysSince(isoString);
  if (days === null) return "Never";

  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 30) return unitsAgo(Math.floor(days / 7), "week");
  // At most 11: days 360-364 would otherwise read "12 months ago", the day before "1 year ago"
  if (days < 365) return unitsAgo(Math.min(11, Math.floor(days / 30)), "month");
  return unitsAgo(Math.floor(days / 365), "year");
}

/** "1 week ago", "2 weeks ago": the unit in singular for exactly one. */
const unitsAgo = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/**
 * The local calendar day of a moment as YYYY-MM-DD: the form date-range
 * filters store. `toISOString().slice(0, 10)` would give the UTC day, which
 * east of UTC is the day before for any time before 01:00 or 02:00 local.
 */
export function toLocalDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Local midnight of a YYYY-MM-DD day, the inverse of toLocalDay.
 * `new Date("YYYY-MM-DD")` would be UTC midnight, the day before west of UTC.
 */
export function fromLocalDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}
