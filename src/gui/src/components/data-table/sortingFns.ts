/**
 * Reusable sorting functions for the DataTable infrastructure, assigned to columns via the
 * `sortingFn` property. Each matches the TanStack Table SortingFn signature:
 *   (rowA, rowB, columnId) => number
 */

import type { Row } from "@tanstack/react-table";
import { tierRank } from "@/lib/tiers";
import type { Tier } from "@/lib/tiers";

/**
 * A column whose value is a T0–T2 tier sorts by privilege, not by its raw value (decision 95):
 * T0, T1, T2, then Unclassified (null), and Unknown (undefined) last.
 */
export function tierSortingFn<TData>(rowA: Row<TData>, rowB: Row<TData>, columnId: string): number {
  return tierRank(rowA.getValue<Tier | null | undefined>(columnId)) - tierRank(rowB.getValue<Tier | null | undefined>(columnId));
}
