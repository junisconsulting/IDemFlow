/**
 * Multi-select checkbox filter for enum columns.
 *
 * Shows a scrollable list of checkboxes for each possible value. The admin
 * can pick any combination. "Select All" and "Clear" links are provided
 * for convenience. Selecting all or none both mean "no filter" (show all).
 */

import type { Column } from "@tanstack/react-table";

import { Checkbox } from "@/components/ui/checkbox";

interface EnumFilterProps {
  /** The TanStack Table column instance to filter */
  column: Column<unknown, unknown>;
}

/** Multi-select checkbox filter driven by column meta options */
export function EnumFilter({ column }: EnumFilterProps) {
  const meta = column.columnDef.meta?.filterMeta;
  if (!meta || meta.filterVariant !== "enum") return null;

  const options = meta.options;
  const selected = (column.getFilterValue() as string[]) ?? [];

  /** Toggle a single option in or out of the selected set */
  function handleToggle(value: string) {
    const newSelected = selected.includes(value)
      ? selected.filter((v) => v !== value)
      : [...selected, value];

    column.setFilterValue(newSelected.length > 0 ? newSelected : undefined);
  }

  /** Select all options — equivalent to clearing the filter */
  function handleSelectAll() {
    column.setFilterValue(undefined);
  }

  /** Clear all selections — also clears the filter (shows all rows) */
  function handleClear() {
    column.setFilterValue(undefined);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground transition-colors"
          onClick={handleSelectAll}
        >
          Select All
        </button>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground transition-colors"
          onClick={handleClear}
        >
          Clear
        </button>
      </div>

      <div className="max-h-[200px] space-y-1 overflow-y-auto">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent"
          >
            <Checkbox
              checked={selected.includes(option.value)}
              onCheckedChange={() => handleToggle(option.value)}
              aria-label={option.label}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
