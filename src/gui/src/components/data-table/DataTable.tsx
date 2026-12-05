/**
 * Shared DataTable component that renders a TanStack Table instance.
 *
 * This is the main table renderer used across all admin pages. It takes a
 * fully configured TanStack Table instance and renders:
 *   - Header row(s) with DataTableColumnHeader (sort + filter)
 *   - Data rows with cell renderers
 *   - Optional expanded row content (for detail panels)
 *   - Empty state message when no rows match filters
 *   - A "Show more" footer when the table is bounded (see ROW_STEP)
 *
 * The table instance is created by the consuming page (via useReactTable),
 * which keeps column definitions, data, and state management co-located
 * with the feature that owns them.
 */

import { Fragment } from "react";
import { flexRender } from "@tanstack/react-table";
import type { Table, Row } from "@tanstack/react-table";

import { Button } from "@/components/ui/button";
import {
  Table as UITable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DataTableColumnHeader } from "@/components/data-table/DataTableColumnHeader";
import { cn } from "@/lib/utils";

/**
 * Rows rendered per step on a bounded table. Tenants with tens of thousands
 * of objects made the list pages sluggish because every row — each with its
 * popovers and menus — sat in the DOM; a bounded table renders this many and
 * grows on request. A table opts in with `getPaginationRowModel()`, an
 * initial page size of ROW_STEP and `autoResetPageIndex: false`, so the page
 * index stays 0 (useEntityTable and the Groups page do). Sorting, filtering,
 * export and "Select all N" still cover every row — only rendering is bounded.
 */
export const ROW_STEP = 200;

interface DataTableProps<TData> {
  /** Fully configured TanStack Table instance */
  table: Table<TData>;
  /** Optional render function for expanded row content (detail panels) */
  renderExpandedRow?: (row: Row<TData>) => React.ReactNode;
  /** Text shown when no results match the current filters */
  emptyMessage?: string;
  /**
   * Optional per-row className hook. Returns extra Tailwind classes to apply
   * to the `<TableRow>` element for the given row — used for example by
   * AppRegistrations to dim rows whose lifecycle action is currently in
   * flight, so admins get immediate feedback on click without waiting for
   * Graph's eventually-consistent beta endpoint.
   */
  getRowClassName?: (row: Row<TData>) => string | undefined;
}

/** Shared table renderer that pairs with TanStack Table for sort, filter, and expansion */
export function DataTable<TData>({
  table,
  renderExpandedRow,
  emptyMessage = "No results matching your filters.",
  getRowClassName,
}: DataTableProps<TData>) {
  const headerGroups = table.getHeaderGroups();
  const rows = table.getRowModel().rows;
  const columnCount = table.getAllColumns().length;
  // Only a table built with a pagination row model is bounded. TanStack
  // reports a page size for every table, so the option itself is the test.
  // Without that model the pre-pagination rows ARE the rendered rows.
  const bounded = table.options.getPaginationRowModel !== undefined;
  const total = table.getPrePaginationRowModel().rows.length;
  const hiddenCount = total - rows.length;

  return (
    <div className="rounded-md border">
      <UITable>
        <TableHeader>
          {headerGroups.map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => {
                const def = header.column.columnDef;
                const title = def.meta?.displayName ?? (typeof def.header === "string" ? def.header : undefined);
                return (
                  <TableHead
                    key={header.id}
                    colSpan={header.colSpan}
                    className={cn(header.column.columnDef.meta?.headerClassName)}
                  >
                    {header.isPlaceholder ? null : title === undefined ? (
                      // No title: a display column (select, expand, actions) renders its own header.
                      // Not `typeof header === "function"`: TanStack gives every column a default one.
                      flexRender(def.header, header.getContext())
                    ) : (
                      <DataTableColumnHeader column={header.column} table={table} title={title} />
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>

        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columnCount} className="h-24 text-center">
                {emptyMessage}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <Fragment key={row.id}>
                <TableRow
                  data-state={row.getIsSelected() ? "selected" : undefined}
                  className={getRowClassName?.(row)}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn(cell.column.columnDef.meta?.cellClassName)}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </TableCell>
                  ))}
                </TableRow>

                {/* Expanded row content: renders below the data row with full colspan */}
                {renderExpandedRow && row.getIsExpanded() && (
                  <TableRow>
                    <TableCell colSpan={columnCount} className="p-0">
                      {renderExpandedRow(row)}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            ))
          )}
        </TableBody>
      </UITable>

      {/* Growing the page size (index stays 0) never moves the rows already
          on screen, so background data patches cannot jump the view. */}
      {bounded && hiddenCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
          <span>
            Showing {rows.length} of {total}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                table.setPageSize(table.getState().pagination.pageSize + ROW_STEP)
              }
            >
              Show {Math.min(ROW_STEP, hiddenCount)} more
            </Button>
            <Button variant="ghost" size="sm" onClick={() => table.setPageSize(total)}>
              Show all {total}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
