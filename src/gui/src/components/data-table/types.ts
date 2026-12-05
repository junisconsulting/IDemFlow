/**
 * Filter type definitions for the shared DataTable infrastructure.
 *
 * Each column can declare a filterMeta in its column definition to enable
 * per-column filtering. The filterVariant discriminator determines which
 * filter UI renders and which filter function applies.
 */

import "@tanstack/react-table";
import type { RowData } from "@tanstack/react-table";

/** Preset option for date-range and count-range filters */
export interface FilterPreset {
  label: string;
  value: string;
}

/**
 * Discriminated union of filter configurations attached to column meta.
 * Each variant drives both the filter UI component and the matching filter function.
 */
export type ColumnFilterMeta =
  | { filterVariant: "text" }
  | { filterVariant: "text-with-empty"; emptyLabel: string }
  | { filterVariant: "enum"; options: { label: string; value: string }[] }
  | { filterVariant: "boolean"; trueLabel: string; falseLabel: string }
  | { filterVariant: "date-range"; includeNever?: boolean }
  | { filterVariant: "count-range"; presets: FilterPreset[] }
  | { filterVariant: "owner-search" }
  | { filterVariant: "permission-search" }
  | {
      filterVariant: "credential";
      typeOptions: { label: string; value: string }[];
      statusOptions: { label: string; value: string }[];
    };

/** Filter value shape for text-with-empty filters (text search + "show empty only" toggle) */
export interface TextWithEmptyFilterValue {
  text: string;
  showEmptyOnly: boolean;
}

/** Filter value shape for date-range filters (from/to calendar picker) */
export interface DateRangeFilterValue {
  from: string | null;
  to: string | null;
  includeNever: boolean;
  /**
   * When true, show ONLY rows with no date at all (e.g. users who have
   * never signed in). Takes precedence over from/to and includeNever —
   * the date range is ignored while this is active.
   */
  neverOnly?: boolean;
  /**
   * A row without a date is judged by its creation date instead
   * (`signin=idle:<days>`; Inactive Guest Cleanup also counts the invitation's
   * acceptance, this filter does not); the column's filterFn applies it. Unset
   * by any change in the popover.
   */
  orCreated?: boolean;
}

/** Filter value shape for the compound credential filter (type × status) */
export interface CredentialFilterValue {
  types: string[];
  statuses: string[];
  noCredentials: boolean;
  /** "Expiring" means within N days instead of 30 (`credentials=expiring:<days>`); unset by any status toggle. */
  expiringWithinDays?: number;
}

/**
 * Augment TanStack Table's ColumnMeta to include our filter configuration.
 * This lets column definitions declare their filter type inline with meta:{}.
 */
declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    filterMeta?: ColumnFilterMeta;
    /** Human-readable column label for filter chips and aria-labels */
    displayName?: string;
    /** Short help shown as the header's native tooltip (`title`) */
    description?: string;
    /** Extract owner names from a row for the owner-search filter */
    getOwnerNames?: (row: unknown) => string[];
    /** Extract permission names from a row for the permission-search filter */
    getPermissionNames?: (row: unknown) => string[];
    /**
     * Optional Tailwind classes applied to the `<TableHead>` element
     * of this column. Used today to make one column sticky on
     * horizontal scroll (`sticky left-0 bg-muted z-20` on the header
     * of the first column) without having to fork the shared DataTable
     * component. Merged via `cn()` so the caller's classes override
     * the DataTable's defaults.
     */
    headerClassName?: string;
    /**
     * Optional Tailwind classes applied to the `<TableCell>` element
     * of this column for every data row. Counterpart to
     * `headerClassName` — keep them in sync if you want sticky columns
     * to actually stick, because the header and body cells are
     * rendered by separate code paths.
     */
    cellClassName?: string;
  }
}
