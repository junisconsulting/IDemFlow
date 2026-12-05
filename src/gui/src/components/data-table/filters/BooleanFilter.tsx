/**
 * Boolean toggle filter for columns with true/false values.
 *
 * Shows two checkboxes with admin-friendly labels (e.g., "Enabled" / "Disabled").
 * When both or neither are checked, no filter is applied (show all rows).
 * The labels come from column meta (trueLabel, falseLabel).
 */

import type { Column } from "@tanstack/react-table";

import { Checkbox } from "@/components/ui/checkbox";

interface BooleanFilterProps {
  /** The TanStack Table column instance to filter */
  column: Column<unknown, unknown>;
}

/** Two-checkbox boolean filter driven by column meta labels */
export function BooleanFilter({ column }: BooleanFilterProps) {
  const meta = column.columnDef.meta?.filterMeta;
  if (!meta || meta.filterVariant !== "boolean") return null;

  const { trueLabel, falseLabel } = meta;
  const selected = (column.getFilterValue() as boolean[]) ?? [];

  /** Toggle a boolean value in or out of the selected set */
  function handleToggle(value: boolean) {
    const isCurrentlySelected = selected.includes(value);
    let newSelected: boolean[];

    if (isCurrentlySelected) {
      newSelected = selected.filter((v) => v !== value);
    } else {
      newSelected = [...selected, value];
    }

    // Both or neither selected means "no filter" — clear it
    if (newSelected.length === 0 || newSelected.length === 2) {
      column.setFilterValue(undefined);
    } else {
      column.setFilterValue(newSelected);
    }
  }

  return (
    <div className="space-y-1">
      <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent">
        <Checkbox
          checked={selected.includes(true)}
          onCheckedChange={() => handleToggle(true)}
          aria-label={trueLabel}
        />
        <span>{trueLabel}</span>
      </label>
      <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent">
        <Checkbox
          checked={selected.includes(false)}
          onCheckedChange={() => handleToggle(false)}
          aria-label={falseLabel}
        />
        <span>{falseLabel}</span>
      </label>
    </div>
  );
}
