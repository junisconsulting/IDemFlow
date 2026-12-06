import { useMemo, useState } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getExpandedRowModel,
  getPaginationRowModel,
} from "@tanstack/react-table";
import type {
  ColumnFiltersState,
  ExpandedState,
  FilterFn,
  RowSelectionState,
  SortingState,
  Table,
  TableOptions,
  VisibilityState,
} from "@tanstack/react-table";
import { useColumnVisibility, withFilteredColumnsShown } from "@/hooks/useColumnVisibility";
import { ROW_STEP } from "@/components/data-table/DataTable";

interface UseEntityTableOptions<TData> {
  data: TData[];
  /** Same shape useReactTable takes, so a columns factory passes straight through. */
  columns: TableOptions<TData>["columns"];
  /**
   * Stable per-row identity. REQUIRED on purpose — see the note on the hook.
   */
  getRowId: (row: TData) => string;
  /** Columns hidden whatever the preference says, e.g. one that belongs to another tab. */
  hiddenColumns?: readonly string[];
  /** Table name for the persisted column-visibility preference. */
  storageName: string;
  /** Columns hidden until the admin turns them on. */
  visibilityDefaults?: VisibilityState;
  /** Sort applied before the admin touches a header. */
  initialSorting?: SortingState;
  /** Column filters applied on every visit, shown as removable chips. */
  initialColumnFilters?: ColumnFiltersState;
  /** Matcher behind the search box. Omit for a table with no global search. */
  globalFilterFn?: FilterFn<TData>;
  /** Enables checkbox selection (bulk actions); a function enables it per row. */
  selectable?: boolean | ((row: TData) => boolean);
  /** Enables per-row detail expansion. */
  expandable?: boolean;
}

interface UseEntityTableResult<TData> {
  table: Table<TData>;
  globalFilter: string;
  setGlobalFilter: (value: string) => void;
  /** Only ever used to clear the selection after a bulk action. */
  setRowSelection: (value: RowSelectionState) => void;
  /** localStorage key, handed to DataTableColumnVisibility. */
  visibilityStorageKey: string;
}

/**
 * Shared TanStack Table setup for the entity list pages.
 *
 * Devices, cloud users, app registrations, enterprise apps, SCIM
 * connections, App Proxy apps and automations all need the same six pieces
 * of state and the same row models. They differ only in row identity, the
 * global-filter matcher, and whether rows can be selected or expanded — so
 * those are the parameters, and everything else is decided once here.
 *
 * `getRowId` is mandatory deliberately. Without a stable row id TanStack
 * keys rows by ARRAY INDEX, so a background refetch that reorders the list
 * silently retargets an open selection: a bulk Disable or Delete then hits
 * different objects than the admin ticked. Every list page gets this right
 * today, but nothing enforced it — a required parameter does.
 *
 * Rendering is bounded to ROW_STEP rows (DataTable's "Show more" footer
 * grows it). The page index is never moved off 0 and auto-reset is off:
 * TanStack otherwise resets it — and re-renders every row — on each data
 * patch, which background enrichment produces many times per load.
 */
export function useEntityTable<TData>({
  data,
  columns,
  getRowId,
  storageName,
  visibilityDefaults,
  hiddenColumns,
  initialSorting = [],
  initialColumnFilters = [],
  globalFilterFn,
  selectable = false,
  expandable = false,
}: UseEntityTableOptions<TData>): UseEntityTableResult<TData> {
  const [globalFilter, setGlobalFilter] = useState("");
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(initialColumnFilters);
  const [sorting, setSorting] = useState<SortingState>(initialSorting);
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [columnVisibility, onColumnVisibilityChange, visibilityStorageKey] =
    useColumnVisibility(storageName, visibilityDefaults);
  const shownVisibility = useMemo(() => {
    const shown = withFilteredColumnsShown(columnVisibility, columnFilters);
    return hiddenColumns?.length ? { ...shown, ...Object.fromEntries(hiddenColumns.map((id) => [id, false])) } : shown;
  }, [columnVisibility, columnFilters, hiddenColumns]);

  const table = useReactTable({
    data,
    columns,
    getRowId,
    state: {
      globalFilter,
      columnFilters,
      sorting,
      expanded,
      columnVisibility: shownVisibility,
      rowSelection,
    },
    onGlobalFilterChange: setGlobalFilter,
    onColumnFiltersChange: setColumnFilters,
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    onColumnVisibilityChange,
    onRowSelectionChange: setRowSelection,
    enableRowSelection: typeof selectable === "function" ? (row) => selectable(row.original) : selectable,
    globalFilterFn,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    // Reset to defaults in the Columns menu falls back to initialState, so the page defaults go here too
    initialState: {
      pagination: { pageIndex: 0, pageSize: ROW_STEP },
      columnVisibility: visibilityDefaults ?? {},
    },
    autoResetPageIndex: false,
    ...(expandable
      ? { getExpandedRowModel: getExpandedRowModel(), getRowCanExpand: () => true }
      : {}),
  });

  return { table, globalFilter, setGlobalFilter, setRowSelection, visibilityStorageKey };
}
