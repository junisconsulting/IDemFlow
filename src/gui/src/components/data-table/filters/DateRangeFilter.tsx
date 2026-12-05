/**
 * Date range filter with calendar pickers for "from" and "to" dates.
 *
 * Admins can select a custom date range using two inline calendar pickers.
 * Quick-select buttons (7d, 30d, 90d) provide shortcuts for common ranges.
 * An optional "Include never" checkbox shows rows with no date value
 * (e.g. apps that have never been used or users who never signed in), and
 * an "Only never" button narrows the result to exclusively those rows.
 */

import { useState } from "react";
import type { Column } from "@tanstack/react-table";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import type { DateRangeFilterValue } from "@/components/data-table/types";
import { fromLocalDay, toLocalDay } from "@/lib/dateUtils";
import { daysAgo } from "@/lib/listUrlFilters";

interface DateRangeFilterProps {
  /** The TanStack Table column instance to filter */
  column: Column<unknown, unknown>;
}

/** Format an ISO date string as a short locale date for display */
function formatShort(iso: string | null): string {
  if (!iso) return "—";
  return fromLocalDay(iso).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

const EMPTY: DateRangeFilterValue = {
  from: null,
  to: null,
  includeNever: false,
  neverOnly: false,
};

/** Date range filter with calendar pickers and quick-select shortcuts */
export function DateRangeFilter({ column }: DateRangeFilterProps) {
  const meta = column.columnDef.meta?.filterMeta;
  if (!meta || meta.filterVariant !== "date-range") return null;

  const current = (column.getFilterValue() as DateRangeFilterValue) ?? EMPTY;
  const showNeverToggle = meta.includeNever !== false;
  // "Only never" mode — when active the date range is disabled and ignored.
  const neverOnly = current.neverOnly === true;

  // Track which calendar is visible: "from", "to", or null
  const [activePicker, setActivePicker] = useState<"from" | "to" | null>(null);

  /** Update the filter value, clearing it when empty; a hand-set range judges by the column's own date only */
  function update(next: DateRangeFilterValue) {
    if (!next.from && !next.to && !next.includeNever && !next.neverOnly) {
      column.setFilterValue(undefined);
    } else {
      column.setFilterValue({ ...next, orCreated: undefined });
    }
  }

  /** Apply a quick-select shortcut (last N days) */
  function applyQuickRange(days: number) {
    update({
      ...current,
      from: daysAgo(days, new Date()),
      to: toLocalDay(new Date()),
      // A concrete range and "only never" are mutually exclusive.
      neverOnly: false,
    });
    setActivePicker(null);
  }

  /** Handle calendar date selection for from/to */
  function handleDateSelect(type: "from" | "to", date: Date | undefined) {
    if (!date) return;
    // The picker hands over local midnight of the picked day.
    const iso = toLocalDay(date);
    update({ ...current, [type]: iso, neverOnly: false });
    setActivePicker(null);
  }

  /** Toggle the "only never" mode on or off */
  function toggleNeverOnly() {
    update({
      ...current,
      neverOnly: !neverOnly,
      // Entering "only never" clears the range + include-never toggle so
      // the two states never silently conflict.
      ...(!neverOnly ? { from: null, to: null, includeNever: false } : {}),
    });
    setActivePicker(null);
  }

  return (
    <div className="space-y-3">
      {/* Quick-select shortcuts */}
      <div className="flex gap-1">
        {[
          { label: "7d", days: 7 },
          { label: "30d", days: 30 },
          { label: "90d", days: 90 },
        ].map(({ label, days }) => (
          <Button
            key={label}
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs flex-1"
            onClick={() => applyQuickRange(days)}
            disabled={neverOnly}
          >
            {label}
          </Button>
        ))}
      </div>

      {/* From / To date buttons */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-xs text-muted-foreground mb-1">From</p>
          <Button
            variant="outline"
            size="sm"
            className="w-full h-8 text-xs justify-start font-normal"
            onClick={() => setActivePicker(activePicker === "from" ? null : "from")}
            disabled={neverOnly}
          >
            {formatShort(current.from)}
          </Button>
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">To</p>
          <Button
            variant="outline"
            size="sm"
            className="w-full h-8 text-xs justify-start font-normal"
            onClick={() => setActivePicker(activePicker === "to" ? null : "to")}
            disabled={neverOnly}
          >
            {formatShort(current.to)}
          </Button>
        </div>
      </div>

      {/* Inline calendar when a picker is active */}
      {activePicker && !neverOnly && (
        <div className="border rounded-md">
          <Calendar
            mode="single"
            selected={
              current[activePicker]
                ? fromLocalDay(current[activePicker]!)
                : undefined
            }
            onSelect={(date) => handleDateSelect(activePicker, date)}
            disabled={{ after: new Date() }}
            defaultMonth={
              current[activePicker]
                ? fromLocalDay(current[activePicker]!)
                : new Date()
            }
          />
        </div>
      )}

      {/* Null-date controls for columns with "never" semantics */}
      {showNeverToggle && (
        <div className="space-y-2">
          {/* "Only never" — narrows the result to exclusively the rows with
              no date at all (e.g. users who never signed in). */}
          <Button
            variant={neverOnly ? "default" : "outline"}
            size="sm"
            className="h-7 w-full px-2 text-xs"
            onClick={toggleNeverOnly}
            aria-pressed={neverOnly}
          >
            Only never
          </Button>

          {/* "Include never" — additive toggle; meaningless (and hidden)
              once "Only never" is active. */}
          {!neverOnly && (
            <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent">
              <Checkbox
                checked={current.includeNever}
                onCheckedChange={(checked) =>
                  update({ ...current, includeNever: checked === true })
                }
                aria-label="Include items with no date"
              />
              <span>Include never</span>
            </label>
          )}
        </div>
      )}

      {/* Clear button */}
      {(current.from || current.to || current.includeNever || current.neverOnly) && (
        <button
          type="button"
          className="w-full text-xs text-center text-muted-foreground hover:text-foreground transition-colors"
          onClick={() => {
            column.setFilterValue(undefined);
            setActivePicker(null);
          }}
        >
          Clear
        </button>
      )}
    </div>
  );
}
