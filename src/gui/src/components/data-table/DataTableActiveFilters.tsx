/**
 * Active filter chips bar displayed above the DataTable.
 *
 * Shows a Badge for each currently active column filter with a human-readable
 * summary of what's filtered and an X button to remove individual filters.
 * A "Clear all" button appears when any filters are active. This gives admins
 * instant visibility into which filters are applied and one-click removal.
 *
 * Returns null when no filters are active to avoid empty whitespace.
 */

import { X } from "lucide-react";
import type { Table, Column } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ColumnFilterMeta, FilterPreset, CredentialFilterValue, DateRangeFilterValue, TextWithEmptyFilterValue } from "@/components/data-table/types";
import { fromLocalDay } from "@/lib/dateUtils";

interface DataTableActiveFiltersProps<TData> {
  /** The TanStack Table instance */
  table: Table<TData>;
}

/**
 * Build a human-readable summary string for a given filter value,
 * based on the column's filter variant. Admins see friendly labels
 * instead of raw filter values.
 */
export function getFilterSummary(
  filterMeta: ColumnFilterMeta | undefined,
  filterValue: unknown
): string {
  if (!filterMeta) return String(filterValue);

  switch (filterMeta.filterVariant) {
    case "text": {
      const text = String(filterValue ?? "");
      return text.length > 20 ? `${text.slice(0, 20)}...` : text;
    }

    case "text-with-empty": {
      const value = filterValue as TextWithEmptyFilterValue;
      if (value.showEmptyOnly) return filterMeta.emptyLabel;
      return value.text.length > 20 ? `${value.text.slice(0, 20)}...` : value.text;
    }

    case "enum": {
      const selected = filterValue as string[];
      if (!selected || selected.length === 0) return "All";
      if (selected.length <= 2) {
        // Show the human-readable labels for the selected values
        return selected
          .map((val) => {
            const option = filterMeta.options.find((o) => o.value === val);
            return option?.label ?? val;
          })
          .join(", ");
      }
      return `${selected.length} selected`;
    }

    case "boolean": {
      const boolValues = filterValue as boolean[];
      if (!boolValues || boolValues.length === 0) return "All";
      return boolValues
        .map((v) => (v ? filterMeta.trueLabel : filterMeta.falseLabel))
        .join(", ");
    }

    case "date-range": {
      const rangeVal = filterValue as DateRangeFilterValue;
      // "Only never" overrides the range entirely.
      if (rangeVal.neverOnly) return "never only";
      if (rangeVal.orCreated && rangeVal.to) return `no sign-in (or created) until ${formatDateShort(rangeVal.to)}`;
      const parts: string[] = [];
      if (rangeVal.from) parts.push(formatDateShort(rangeVal.from));
      if (rangeVal.to) parts.push(formatDateShort(rangeVal.to));
      const rangeStr = parts.length === 2 ? parts.join(" – ") : parts.length === 1 ? (rangeVal.from ? `from ${parts[0]}` : `until ${parts[0]}`) : "";
      if (rangeVal.includeNever) return rangeStr ? `${rangeStr} + never` : "never";
      return rangeStr || "All";
    }

    case "count-range": {
      const presetValue = filterValue as string;
      return findPresetLabel(filterMeta.presets, presetValue);
    }

    case "owner-search": {
      const ownerVal = filterValue as { names: string[]; noOwner: boolean };
      const parts: string[] = [];
      if (ownerVal.names.length <= 2) parts.push(ownerVal.names.join(", "));
      else parts.push(`${ownerVal.names.length} owners`);
      if (ownerVal.noOwner) parts.push("No owner");
      return parts.filter(Boolean).join(" + ");
    }

    case "permission-search": {
      const perms = (filterValue as string[]) ?? [];
      if (perms.length === 0) return "All";
      if (perms.length <= 2) return perms.join(", ");
      return `${perms.length} permissions`;
    }

    case "credential": {
      const credVal = filterValue as CredentialFilterValue;
      const parts: string[] = [];
      if (credVal.types.length > 0) {
        const labels = credVal.types.map((v) => {
          const opt = filterMeta.typeOptions.find((o) => o.value === v);
          return opt?.label ?? v;
        });
        parts.push(labels.join(", "));
      }
      if (credVal.statuses.length > 0) {
        const labels = credVal.statuses.map((v) => {
          if (v === "expiring" && credVal.expiringWithinDays !== undefined)
            return `Expiring within ${credVal.expiringWithinDays} days`;
          const opt = filterMeta.statusOptions.find((o) => o.value === v);
          return opt?.label ?? v;
        });
        parts.push(labels.join(", "));
      }
      if (credVal.noCredentials) parts.push("None");
      return parts.join(" · ");
    }

    default:
      return String(filterValue);
  }
}

/** Format an ISO date string as a short locale date for chip display */
function formatDateShort(iso: string): string {
  return fromLocalDay(iso).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
  });
}

/** Look up a preset's human-readable label by its value key */
function findPresetLabel(presets: FilterPreset[], value: string): string {
  const preset = presets.find((p) => p.value === value);
  return preset?.label ?? value;
}

/** Active filter chips with per-filter removal and a global "Clear all" button */
export function DataTableActiveFilters<TData>({
  table,
}: DataTableActiveFiltersProps<TData>) {
  const columnFilters = table.getState().columnFilters;

  // Nothing to show when no filters are active
  if (columnFilters.length === 0) return null;

  /** Get the Column object to read its meta for display name and filter config */
  function getColumn(columnId: string): Column<TData, unknown> | undefined {
    return table.getColumn(columnId);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {columnFilters.map((filter) => {
        const column = getColumn(filter.id);
        const filterMeta = column?.columnDef.meta?.filterMeta;
        const displayName =
          column?.columnDef.meta?.displayName ?? filter.id;
        const summary = getFilterSummary(filterMeta, filter.value);

        return (
          <Badge
            key={filter.id}
            variant="secondary"
            className="gap-1 pr-1"
          >
            <span className="font-medium">{displayName}:</span>
            <span>{summary}</span>
            <button
              type="button"
              className="ml-0.5 rounded-sm p-0.5 hover:bg-accent"
              onClick={() => column?.setFilterValue(undefined)}
              aria-label={`Clear ${displayName} filter`}
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        );
      })}

      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={() => table.resetColumnFilters()}
      >
        Clear all
      </Button>
    </div>
  );
}
