import type { ColumnDef } from "@tanstack/react-table";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * Reusable select column for TanStack Table.
 *
 * Prepend the result of this factory to any table's column array to enable
 * per-row bulk selection with a header-level "select visible rows"
 * checkbox. The column is non-sortable, non-filterable, and cannot be hidden
 * via the column visibility toggle — it always stays in the leftmost slot.
 *
 * Ticking the header selects only the rows ON SCREEN (the page rows of a
 * bounded table, see ROW_STEP in DataTable). Bounded tables render a slice
 * of the filtered set, and Users, Groups and Devices carry bulk Delete — a
 * header tick must never select rows the admin cannot see. Unticking clears
 * the WHOLE selection, and any selection shows as "indeterminate", so a
 * selection made off screen (SelectAllButton, "Select all N") can neither
 * hide behind an empty header nor survive an untick. On a table without a
 * pagination row model the page rows ARE the filtered rows.
 *
 * Works best when the hosting table also passes `getRowId` and enables
 * `enableRowSelection: true` in its useReactTable config.
 *
 * `getLabel` names a row for its checkbox ("Select Jane Doe"), so a screen
 * reader does not read out the row id, which is an object id.
 */
export function createSelectColumn<TData>(getLabel: (row: TData) => string): ColumnDef<TData, unknown> {
  return {
    id: "__select",
    enableSorting: false,
    enableHiding: false,
    enableColumnFilter: false,
    size: 36,
    header: ({ table }) => (
      <Checkbox
        checked={
          table.getIsAllPageRowsSelected()
            ? true
            : table.getSelectedRowModel().rows.length > 0
              ? "indeterminate"
              : false
        }
        // Ticking selects the visible rows; unticking clears EVERYTHING. A
        // page-scoped untick would leave off-screen rows (e.g. from "Select
        // all N") selected for the next bulk Delete without any visible tick.
        onCheckedChange={(value) =>
          value ? table.toggleAllPageRowsSelected(true) : table.setRowSelection({})
        }
        aria-label="Select all visible rows"
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        checked={row.getIsSelected()}
        disabled={!row.getCanSelect()}
        onCheckedChange={(value) => row.toggleSelected(!!value)}
        onClick={(e) => e.stopPropagation()}
        aria-label={`Select ${getLabel(row.original)}`}
      />
    ),
  };
}
