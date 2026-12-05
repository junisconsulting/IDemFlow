/**
 * Count-range preset filter for numeric columns.
 *
 * Same interaction pattern as DateRangeFilter: single-select preset buttons.
 * Click the active preset to clear it, click another to switch. "All" clears.
 *
 * Presets are defined in column meta (e.g., "0", "1-2", "3+", "6+").
 */

import type { Column } from "@tanstack/react-table";

import { Button } from "@/components/ui/button";

interface CountRangeFilterProps {
  /** The TanStack Table column instance to filter */
  column: Column<unknown, unknown>;
}

/** Single-select preset buttons for filtering by numeric count range */
export function CountRangeFilter({ column }: CountRangeFilterProps) {
  const meta = column.columnDef.meta?.filterMeta;
  if (!meta || meta.filterVariant !== "count-range") return null;

  const presets = meta.presets;
  const currentValue = column.getFilterValue() as string | undefined;

  /** Select a preset, or clear the filter if clicking the already-active one */
  function handleSelect(presetValue: string) {
    if (currentValue === presetValue) {
      column.setFilterValue(undefined);
    } else {
      column.setFilterValue(presetValue);
    }
  }

  return (
    <div className="flex flex-col gap-0.5">
      <Button
        variant={currentValue == null ? "secondary" : "ghost"}
        size="sm"
        className="justify-start"
        onClick={() => column.setFilterValue(undefined)}
      >
        All
      </Button>
      {presets.map((preset) => (
        <Button
          key={preset.value}
          variant={currentValue === preset.value ? "secondary" : "ghost"}
          size="sm"
          className="justify-start"
          onClick={() => handleSelect(preset.value)}
        >
          {preset.label}
        </Button>
      ))}
    </div>
  );
}
