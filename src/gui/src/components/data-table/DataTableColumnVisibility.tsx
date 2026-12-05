/**
 * Column visibility toggle dropdown for data tables.
 *
 * Renders a "Columns" button that opens a dropdown with checkbox items
 * for each toggleable column. Columns with `enableHiding: false` are
 * excluded from the menu. A "Reset to defaults" option restores the
 * initial column visibility state.
 *
 * Column visibility preferences are persisted to localStorage so they
 * survive page navigation and browser restarts.
 */

import { SlidersHorizontal } from "lucide-react";
import type { Table } from "@tanstack/react-table";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface DataTableColumnVisibilityProps<TData> {
  /** The TanStack Table instance */
  table: Table<TData>;
  /** localStorage key for persisting visibility preferences */
  storageKey?: string;
}

/** Dropdown menu that lets admins toggle column visibility */
export function DataTableColumnVisibility<TData>({
  table,
  storageKey,
}: DataTableColumnVisibilityProps<TData>) {
  const allColumns = table.getAllColumns();
  const toggleableColumns = allColumns.filter(
    (col) => col.getCanHide() && col.columnDef.meta?.displayName
  );

  // Nothing to toggle if all columns are non-hideable
  if (toggleableColumns.length === 0) return null;

  const hasHiddenColumns = toggleableColumns.some((col) => !col.getIsVisible());

  /** Restore the page's default visibility (the table's initialState) and clear the localStorage entry */
  function handleReset() {
    table.resetColumnVisibility();
    if (storageKey) {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        // localStorage unavailable — ignore silently
      }
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-9 gap-1.5"
          aria-label="Toggle column visibility"
        >
          <SlidersHorizontal className="h-4 w-4" />
          <span>Columns</span>
          {hasHiddenColumns && (
            <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-foreground" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {toggleableColumns.map((column) => (
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={column.getIsVisible()}
            onCheckedChange={(checked) => column.toggleVisibility(checked)}
          >
            {column.columnDef.meta?.displayName ?? column.id}
          </DropdownMenuCheckboxItem>
        ))}
        {/* Always offered: a page may hide columns by default, so "all visible" can differ from the defaults too */}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={handleReset}>
          Reset to defaults
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
