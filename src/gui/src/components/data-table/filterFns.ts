/**
 * Reusable filter functions for the DataTable infrastructure.
 *
 * Each function matches the TanStack Table FilterFn signature:
 *   (row, columnId, filterValue) => boolean
 *
 * These are assigned to columns via the `filterFn` property in column definitions.
 * The filter value shape varies per variant (string[], boolean[], string, etc.).
 */

import { fromLocalDay } from "@/lib/dateUtils";
import type { Row } from "@tanstack/react-table";

/**
 * Wrap a label map as the { label, value } options the enum filter expects.
 * The label doubles as the value, so the column accessor must return the
 * label too — that is what makes `enumFilterFn` match.
 */
export function optionsFrom(labels: Record<string, string>): { label: string; value: string }[] {
  return Object.values(labels).map((label) => ({ label, value: label }));
}

/**
 * Wrap a filter so a row whose value is not known yet (still loading, or a
 * failed read) never matches an active filter. Sentinel accessor values can't
 * do this: dateRangeFilterFn reads any non-date as "never", countRangeFilterFn
 * any non-number as 0 — both would claim a fact nobody has read.
 */
export function knownOnly<TData, TValue>(
  isKnown: (row: TData) => boolean,
  filterFn: (row: Row<TData>, columnId: string, filterValue: TValue) => boolean
): (row: Row<TData>, columnId: string, filterValue: TValue) => boolean {
  return (row, columnId, filterValue) =>
    isKnown(row.original) && filterFn(row, columnId, filterValue);
}

/**
 * Enum (multi-select) filter: checks if the cell value is included in the
 * selected options array. An empty array means "no filter" (show all).
 */
export function enumFilterFn<TData>(
  row: Row<TData>,
  columnId: string,
  filterValue: string[]
): boolean {
  if (!filterValue || filterValue.length === 0) return true;
  const cellValue = row.getValue<string>(columnId);
  return filterValue.includes(cellValue);
}

/**
 * Boolean filter: checks if the cell's boolean value is included in the
 * selected values array. Empty array or both selected means "show all".
 */
export function booleanFilterFn<TData>(
  row: Row<TData>,
  columnId: string,
  filterValue: boolean[]
): boolean {
  if (!filterValue || filterValue.length === 0 || filterValue.length === 2) {
    return true;
  }
  const cellValue = row.getValue<boolean>(columnId);
  return filterValue.includes(cellValue);
}

/**
 * Date-range filter: matches rows against a from/to date range.
 * filterValue is a DateRangeFilterValue with optional from, to, includeNever,
 * and neverOnly. If includeNever is true, rows with null dates also match
 * (e.g. "never signed in"). If neverOnly is true, ONLY rows with null dates
 * match and the from/to range is ignored.
 */
export function dateRangeFilterFn<TData>(
  row: Row<TData>,
  columnId: string,
  filterValue: {
    from: string | null;
    to: string | null;
    includeNever: boolean;
    neverOnly?: boolean;
  }
): boolean {
  if (!filterValue) return true;
  const { from, to, includeNever, neverOnly } = filterValue;

  // No range, no "include never", no "never only" — nothing to filter
  if (!from && !to && !includeNever && !neverOnly) return true;

  const cellValue = row.getValue(columnId);
  const cellDate = parseDateValue(cellValue);

  // "Never only" — keep exclusively the rows that have no date at all.
  // Takes precedence over the date range and the includeNever toggle.
  if (neverOnly) return !cellDate;

  // Row has no date — only show if "include never" is checked
  if (!cellDate) return includeNever;

  // "Include never" is checked but no date range — show both null and dated rows
  if (!from && !to) return true;

  // Compare against range bounds (inclusive): the bounds are local days
  if (from) {
    if (cellDate < fromLocalDay(from)) return false;
  }
  if (to) {
    const toDate = fromLocalDay(to);
    toDate.setHours(23, 59, 59, 999);
    if (cellDate > toDate) return false;
  }
  return true;
}

/** Parse a cell value into a Date object, or null if invalid/missing */
function parseDateValue(value: unknown): Date | null {
  if (!value || typeof value !== "string") return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

/**
 * Parse a count-range preset key into a test function.
 * Supports formats: "0" (exact), "1-2" (inclusive range), "3+" (minimum).
 */
function matchesCountPreset(count: number, preset: string): boolean {
  // Exact match: "0"
  if (/^\d+$/.test(preset)) {
    return count === parseInt(preset, 10);
  }
  // Minimum: "3+", "6+"
  if (/^\d+\+$/.test(preset)) {
    const min = parseInt(preset, 10);
    return count >= min;
  }
  // Range: "1-2", "1-5"
  const rangeMatch = preset.match(/^(\d+)-(\d+)$/);
  if (rangeMatch) {
    const min = parseInt(rangeMatch[1], 10);
    const max = parseInt(rangeMatch[2], 10);
    return count >= min && count <= max;
  }
  return true;
}

/**
 * Count-range preset filter: matches rows against predefined numeric ranges.
 * Supports presets like "0", "1-2", "1-5", "3+", "6+".
 */
export function countRangeFilterFn<TData>(
  row: Row<TData>,
  columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;
  const cellValue = row.getValue<number>(columnId);
  const count = typeof cellValue === "number" ? cellValue : 0;
  return matchesCountPreset(count, filterValue);
}

/**
 * Text contains filter: case-insensitive substring search on the cell's
 * string value. Empty search string means "show all".
 */
export function textContainsFilterFn<TData>(
  row: Row<TData>,
  columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;
  const cellValue = row.getValue<string>(columnId);
  if (cellValue == null) return false;
  return String(cellValue).toLowerCase().includes(filterValue.toLowerCase());
}

/**
 * Text filter with "show empty only" support.
 * filterValue is a TextWithEmptyFilterValue with text + showEmptyOnly flag.
 * When showEmptyOnly is true, only rows with empty/null cell values match.
 * When text is set, applies standard case-insensitive substring search.
 */
export function textWithEmptyFilterFn<TData>(
  row: Row<TData>,
  columnId: string,
  filterValue: { text: string; showEmptyOnly: boolean }
): boolean {
  if (!filterValue) return true;
  const { text, showEmptyOnly } = filterValue;

  const cellValue = row.getValue<string>(columnId);
  const isEmpty = cellValue == null || String(cellValue).trim() === "";

  // "Show empty only" mode — return only rows with no value
  if (showEmptyOnly) return isEmpty;

  // Text search mode
  if (!text) return true;
  if (isEmpty) return false;
  return String(cellValue).toLowerCase().includes(text.toLowerCase());
}

/**
 * Status values the Users, Devices and App Registrations lists open with, as
 * an `initialColumnFilters` entry on the status column: recycle-bin entries
 * are only useful for a restore, so they stay hidden until the admin widens
 * or clears the Status filter. Disabled objects stay visible — a disabled
 * account that still holds licences or roles is a clean-up candidate.
 */
export const WITHOUT_DELETED = ["enabled", "disabled"];

/**
 * Empty-list text for a list whose Status filter currently hides deleted
 * objects, so a search for a deleted object does not read as "it is gone".
 * Undefined keeps DataTable's default text.
 */
export function deletedHiddenMessage(statusFilter: unknown): string | undefined {
  return Array.isArray(statusFilter) && statusFilter.length > 0 && !statusFilter.includes("deleted")
    ? "No results matching your filters. Deleted objects are hidden by the Status filter."
    : undefined;
}
