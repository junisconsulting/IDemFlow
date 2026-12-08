/**
 * Column filters a list takes from its URL when it opens, so a link from the
 * start page or the sidebar lands on an already filtered list (spec
 * ui-refocus, decisions 28 and 28a).
 *
 * Each parameter maps onto a column filter the list already has, with the very
 * value its column header would set, so the chip, the header popover and
 * "Clear" behave as if the admin had set it by hand. Only the listed
 * parameters and values are understood; anything else is ignored rather than
 * guessed at. The lists read these once when they open and never write them
 * back.
 */

import type { ColumnFiltersState } from "@tanstack/react-table";
import { tierText } from "@/lib/tiers";
import { toLocalDay } from "@/lib/dateUtils";

/**
 * `type=` values of the Users list, mapped to its Type filter options. guest,
 * admin and member are the Guests, Admin accounts and Members tabs' sets
 * (lib/users/userTabs.ts); guestPending matches no tab.
 */
const TYPE_PARAM = new Map<string, string[]>([
  ["guest", ["Guest"]],
  ["guestPending", ["Guest (Pending)"]],
  ["admin", ["Admin Account"]],
  ["member", ["Cloud Member"]],
]);

/** Owners filter "No owner", as the owner-search popover sets it */
const NO_OWNER = { names: [], noOwner: true };

/** Text filter "No reference" etc., as the text-with-empty popover sets it */
const EMPTY_ONLY = { text: "", showEmptyOnly: true };

/** Date filter "Only never", as the date-range popover sets it */
const NEVER_ONLY = { from: null, to: null, includeNever: false, neverOnly: true };

/** The local day (YYYY-MM-DD) N days before `now`, the form the date-range popover stores */
export function daysAgo(days: number, now: Date): string {
  const d = new Date(now);
  d.setDate(d.getDate() - days);
  return toLocalDay(d);
}

/**
 * The N of "<prefix>:<N>" ("inactive:90", "idle:90", "expiring:14"), or null for anything
 * else. At most five digits, so an absurd N cannot push a date out of range.
 */
function prefixedDays(value: string | null, prefix: "inactive" | "idle" | "expiring"): number | null {
  const match = value?.match(/^(\w+):([1-9]\d{0,4})$/);
  return match && match[1] === prefix ? Number(match[2]) : null;
}

/**
 * Enterprise Apps' Credentials filter value for "expiring within N days"
 * (decision 28a): its own readable label, since the enum chip shows a value
 * that is not one of its options as it is.
 */
export function expiringWithinValue(days: number): string {
  return `Expiring within ${days} days`;
}

/** The N of a value built by `expiringWithinValue`, else null. */
export function expiringWithinDaysOf(value: string): number | null {
  const match = value.match(/^Expiring within (\d+) days$/);
  return match ? Number(match[1]) : null;
}

/**
 * Date filter for "nothing for more than N days": a last date on or before the
 * day before N days ago (a date exactly N days ago is not "more than N").
 * `includeNever` adds the rows that have no date at all.
 */
function olderThan(days: number, now: Date, includeNever: boolean) {
  return { from: null, to: daysAgo(days + 1, now), includeNever, neverOnly: false };
}

/** Turn a column-id → value map into TanStack filters, dropping the unset ones */
function toFilters(entries: Record<string, unknown>): ColumnFiltersState {
  return Object.entries(entries)
    .filter(([, value]) => value !== undefined)
    .map(([id, value]) => ({ id, value }));
}

/** The filters a list always opens with, each replaced by a URL filter on the same column */
export function withDefaultFilters(
  defaults: ColumnFiltersState,
  fromUrl: ColumnFiltersState
): ColumnFiltersState {
  return [...defaults.filter((d) => !fromUrl.some((f) => f.id === d.id)), ...fromUrl];
}

/**
 * App Registrations: `owners=none`, `tier=t0`, `credentials=expired|expiring|expiring:<days>`
 * (plain `expiring` keeps 30 days), `usage=never|inactive:<days>` (no usage for more than
 * N days, or never), `reference=none` (no service management reference).
 */
export function appRegistrationUrlFilters(
  params: URLSearchParams,
  now: Date = new Date()
): ColumnFiltersState {
  const credentials = params.get("credentials");
  const expiringDays = prefixedDays(credentials, "expiring");
  const usage = params.get("usage");
  const days = prefixedDays(usage, "inactive");
  return toFilters({
    ownerCount: params.get("owners") === "none" ? NO_OWNER : undefined,
    tier: params.get("tier") === "t0" ? [tierText("t0")] : undefined,
    credentialStatus:
      credentials === "expired" || credentials === "expiring"
        ? { types: [], statuses: [credentials], noCredentials: false }
        : expiringDays !== null
          ? { types: [], statuses: ["expiring"], noCredentials: false, expiringWithinDays: expiringDays }
          : undefined,
    lastUsage:
      usage === "never" ? NEVER_ONLY : days !== null ? olderThan(days, now, true) : undefined,
    serviceManagementReference: params.get("reference") === "none" ? EMPTY_ONLY : undefined,
  });
}

/** Enterprise Apps: `owners=none`, `tier=t0`, `credentials=expired|expiring|expiring:<days>` */
export function enterpriseAppUrlFilters(params: URLSearchParams): ColumnFiltersState {
  const credentials = params.get("credentials");
  const expiringDays = prefixedDays(credentials, "expiring");
  return toFilters({
    ownerCount: params.get("owners") === "none" ? NO_OWNER : undefined,
    tier: params.get("tier") === "t0" ? [tierText("t0")] : undefined,
    credentialStatus:
      credentials === "expired"
        ? ["Expired"]
        : credentials === "expiring"
          ? ["Expiring"]
          : expiringDays !== null
            ? [expiringWithinValue(expiringDays)]
            : undefined,
  });
}

/**
 * Users: `type=guest|guestPending|admin|member`, `signin=never|inactive:<days>|idle:<days>`,
 * `sponsor=none`, `status=enabled`, `passkey=none`.
 * "inactive" leaves out accounts that never signed in: they are not inactive
 * (decision 14) and have a parameter of their own. "idle" is Inactive Guest
 * Cleanup's criterion (decision 11b): an account that never signed in is
 * judged by its creation date.
 */
export function userUrlFilters(
  params: URLSearchParams,
  now: Date = new Date()
): ColumnFiltersState {
  const signin = params.get("signin");
  const days = prefixedDays(signin, "inactive");
  const idleDays = prefixedDays(signin, "idle");
  return toFilters({
    category: TYPE_PARAM.get(params.get("type") ?? ""),
    lastSignIn:
      signin === "never"
        ? NEVER_ONLY
        : days !== null
          ? olderThan(days, now, false)
          : idleDays !== null
            ? { ...olderThan(idleDays, now, false), orCreated: true }
            : undefined,
    sponsor: params.get("sponsor") === "none" ? { text: "", showEmptyOnly: true } : undefined,
    userStatus: params.get("status") === "enabled" ? ["enabled"] : undefined,
    // The start page's passkey finding (spec admin-passkey-read, decision 44)
    signInMethods: params.get("passkey") === "none" ? ["noPasskey"] : undefined,
  });
}

/**
 * Groups: `owners=none`, `signal=naming` (the Signals filter's "Naming
 * violation"), and `lens=managed`, which sets the page's lens selector rather
 * than a column filter.
 */
export function groupUrlFilters(params: URLSearchParams): {
  columnFilters: ColumnFiltersState;
  lens: "all" | "managed";
} {
  return {
    columnFilters: toFilters({
      // The Owners count filter's "No owner (0)" preset
      ownerCount: params.get("owners") === "none" ? "0" : undefined,
      signals: params.get("signal") === "naming" ? ["naming"] : undefined,
    }),
    lens: params.get("lens") === "managed" ? "managed" : "all",
  };
}
