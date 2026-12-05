import type { Table } from "@tanstack/react-table";
import { CheckCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface SelectAllButtonProps<TData> {
  table: Table<TData>;
}

/**
 * Toolbar button that selects — or clears — every row matching the current
 * filters in a single click.
 *
 * Why it exists: on a large list, narrowing it with filters and then ticking
 * each row checkbox by hand to run a bulk operation is impractical (100+
 * clicks). This button collapses that to one.
 *
 * `toggleAllRowsSelected` and `getIsAllRowsSelected` operate on the FILTERED
 * row model, so the selection matches every row the current filters let
 * through — never the unfiltered tenant-wide set. On a bounded table that
 * includes rows beyond the rendered slice, which is why this is a separate,
 * count-labelled button and the header checkbox selects only visible rows.
 * Adjusting the filters after a select-all and clicking again re-selects the
 * new result.
 *
 * The hosting table must support row selection: a `__select` column added via
 * `createSelectColumn`, a `rowSelection` state slice, and a stable `getRowId`.
 */
export function SelectAllButton<TData>({ table }: SelectAllButtonProps<TData>) {
  const filteredCount = table.getFilteredRowModel().rows.length;
  // Nothing to select — hide the button rather than offer a no-op click.
  if (filteredCount === 0) return null;

  const allSelected = table.getIsAllRowsSelected();

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => table.toggleAllRowsSelected(!allSelected)}
      aria-label={
        allSelected
          ? "Clear selection"
          : `Select all ${filteredCount} filtered rows`
      }
    >
      {allSelected ? (
        <>
          <X className="h-4 w-4" />
          Clear selection
        </>
      ) : (
        <>
          <CheckCheck className="h-4 w-4" />
          Select all {filteredCount}
        </>
      )}
    </Button>
  );
}
