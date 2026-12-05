/**
 * Barrel export for the shared DataTable infrastructure.
 *
 * Import from "@/components/data-table" to access the table component,
 * column header, filter components, filter functions, and type definitions.
 */

// Re-export types (must use `export type` for type-only re-exports under verbatimModuleSyntax)
export type { ColumnFilterMeta, FilterPreset, CredentialFilterValue, DateRangeFilterValue, TextWithEmptyFilterValue } from "@/components/data-table/types";

// Side-effect import: the types.ts module augments @tanstack/react-table's ColumnMeta
import "@/components/data-table/types";

// Core table components
export { DataTable, ROW_STEP } from "@/components/data-table/DataTable";
export { DataTableColumnHeader } from "@/components/data-table/DataTableColumnHeader";
export { DataTableActiveFilters } from "@/components/data-table/DataTableActiveFilters";
export { DataTableSearch } from "@/components/data-table/DataTableSearch";
export { DataTableColumnVisibility } from "@/components/data-table/DataTableColumnVisibility";

// Bulk selection
export { createSelectColumn } from "@/components/data-table/SelectColumn";
export { SelectAllButton } from "@/components/data-table/SelectAllButton";
export { BulkActionsBar } from "@/components/data-table/BulkActionsBar";
export type { BulkAction } from "@/components/data-table/BulkActionsBar";

// Filter functions for use in column definitions
export {
  optionsFrom,
  knownOnly,
  enumFilterFn,
  booleanFilterFn,
  dateRangeFilterFn,
  countRangeFilterFn,
  textContainsFilterFn,
  textWithEmptyFilterFn,
  WITHOUT_DELETED,
  deletedHiddenMessage,
} from "@/components/data-table/filterFns";

// Sorting functions for use in column definitions
export { tierSortingFn } from "@/components/data-table/sortingFns";

// Individual filter components (for advanced/custom usage)
export { TextFilter } from "@/components/data-table/filters/TextFilter";
export { EnumFilter } from "@/components/data-table/filters/EnumFilter";
export { BooleanFilter } from "@/components/data-table/filters/BooleanFilter";
export { DateRangeFilter } from "@/components/data-table/filters/DateRangeFilter";
export { CountRangeFilter } from "@/components/data-table/filters/CountRangeFilter";
export { CredentialFilter } from "@/components/data-table/filters/CredentialFilter";
export { OwnerSearchFilter } from "@/components/data-table/filters/OwnerSearchFilter";
export { PermissionSearchFilter } from "@/components/data-table/filters/PermissionSearchFilter";
export { TextWithEmptyFilter } from "@/components/data-table/filters/TextWithEmptyFilter";
export type { OwnerSearchFilterValue } from "@/components/data-table/filters/OwnerSearchFilter";
