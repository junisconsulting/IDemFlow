/**
 * The tabs of the Users list (spec dashboard-priorities, decisions 3 to 7):
 * each tab is a Type filter set on the one list, never a page of its own.
 */

import type { AccountCategory, CloudUser } from "@/types/cloudUser";
import { getAccountCategory } from "@/types/cloudUser";

/** The four tabs, in their order on the page */
export type UserTab = "all" | "members" | "guests" | "admin";

/** Each tab's label and the Type filter it sets; All sets none */
export const USER_TABS: { id: UserTab; label: string; types: AccountCategory[] | undefined }[] = [
  { id: "all", label: "All", types: undefined },
  { id: "members", label: "Members", types: ["Cloud Member"] },
  // "Guest" already matches pending guests too (userTypeFilterFn in components/users/columns.tsx)
  { id: "guests", label: "Guests", types: ["Guest"] },
  { id: "admin", label: "Admin accounts", types: ["Admin Account"] },
];

/**
 * The tab a Type filter value belongs to: no filter → All, exactly one tab's
 * set (in any order) → that tab, any other filter (e.g. only pending guests) → null.
 */
export function tabForTypeFilter(value: unknown): UserTab | null {
  const values = Array.isArray(value) ? new Set<unknown>(value) : new Set<unknown>();
  if (values.size === 0) return "all";
  const tab = USER_TABS.find(
    (t) => t.types && t.types.length === values.size && t.types.every((type) => values.has(type))
  );
  return tab?.id ?? null;
}

/** What a tab shows as its number: a count, "…" while unread, "?" with the reason when unreadable */
export interface TabCount {
  text: string;
  tooltip?: string;
}

/** What the tab counts are computed from */
export interface TabCountInput {
  users: readonly CloudUser[];
  usersLoading: boolean;
  /** The users read's failure or refusal message, else null */
  usersError: string | null;
  /** The instance's admin-account suffixes; null while they are not read */
  suffixes: readonly string[] | null;
  /** The settings read's own message when the suffixes cannot be read, else null */
  suffixesError: string | null;
}

/**
 * Each tab's number of loaded, not deleted users of its type, independent of
 * every other filter (decision 7). Members and Admin accounts depend on the
 * admin-account suffixes, so they wait for them; Guests and All do not.
 */
export function userTabCounts(input: TabCountInput): Record<UserTab, TabCount> {
  const counts: Record<UserTab, TabCount> = {
    all: { text: "…" },
    members: { text: "…" },
    guests: { text: "…" },
    admin: { text: "…" },
  };
  if (input.usersError !== null) {
    for (const tab of USER_TABS) counts[tab.id] = { text: "?", tooltip: input.usersError };
    return counts;
  }
  if (input.usersLoading) return counts;

  const byCategory = new Map<AccountCategory, number>();
  let all = 0;
  for (const user of input.users) {
    if (user.userStatus === "deleted") continue;
    all++;
    const category = getAccountCategory(user, input.suffixes);
    byCategory.set(category, (byCategory.get(category) ?? 0) + 1);
  }
  counts.all = { text: String(all) };
  counts.guests = { text: String(byCategory.get("Guest") ?? 0) };

  if (input.suffixesError !== null) {
    counts.members = { text: "?", tooltip: input.suffixesError };
    counts.admin = { text: "?", tooltip: input.suffixesError };
  } else if (input.suffixes !== null) {
    counts.members = { text: String(byCategory.get("Cloud Member") ?? 0) };
    counts.admin = { text: String(byCategory.get("Admin Account") ?? 0) };
  }
  return counts;
}
