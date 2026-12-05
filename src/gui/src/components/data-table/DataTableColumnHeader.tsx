/**
 * Column header component with integrated sort toggle and per-column filter popover.
 *
 * Renders a clickable header title for sortable columns, a sort direction indicator,
 * and a filter icon that opens a popover with the appropriate filter UI based on
 * the column's filterMeta configuration. The filter icon visually indicates when
 * a filter is active so admins can see at a glance which columns are filtered.
 */

import type { Column, Table } from "@tanstack/react-table";
import {
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ListFilter,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TextFilter } from "@/components/data-table/filters/TextFilter";
import { TextWithEmptyFilter } from "@/components/data-table/filters/TextWithEmptyFilter";
import { EnumFilter } from "@/components/data-table/filters/EnumFilter";
import { BooleanFilter } from "@/components/data-table/filters/BooleanFilter";
import { DateRangeFilter } from "@/components/data-table/filters/DateRangeFilter";
import { CountRangeFilter } from "@/components/data-table/filters/CountRangeFilter";
import { CredentialFilter } from "@/components/data-table/filters/CredentialFilter";
import { OwnerSearchFilter } from "@/components/data-table/filters/OwnerSearchFilter";
import { PermissionSearchFilter } from "@/components/data-table/filters/PermissionSearchFilter";
import type { ColumnFilterMeta } from "@/components/data-table/types";

interface DataTableColumnHeaderProps<TData, TValue> {
  /** The TanStack Table column instance */
  column: Column<TData, TValue>;
  /** The TanStack Table instance — needed for owner-search filter to access all rows */
  table?: Table<TData>;
  /** Display title shown in the header */
  title: string;
  /** Optional additional CSS classes */
  className?: string;
}

/** Render the correct filter component based on the column's filterVariant */
function FilterContent({
  filterMeta,
  column,
  table,
}: {
  filterMeta: ColumnFilterMeta;
  column: Column<unknown, unknown>;
  table?: Table<unknown>;
}) {
  switch (filterMeta.filterVariant) {
    case "text":
      return <TextFilter column={column} />;
    case "text-with-empty":
      return (
        <TextWithEmptyFilter
          column={column}
          emptyLabel={filterMeta.emptyLabel}
        />
      );
    case "enum":
      return <EnumFilter column={column} />;
    case "boolean":
      return <BooleanFilter column={column} />;
    case "date-range":
      return <DateRangeFilter column={column} />;
    case "count-range":
      return <CountRangeFilter column={column} />;
    case "credential":
      return <CredentialFilter column={column} />;
    case "owner-search": {
      const getOwnerNames = column.columnDef.meta?.getOwnerNames;
      if (!table || !getOwnerNames) return null;
      return (
        <OwnerSearchFilter
          column={column}
          table={table}
          getOwnerNames={getOwnerNames}
        />
      );
    }
    case "permission-search": {
      const getPermissionNames = column.columnDef.meta?.getPermissionNames;
      if (!table || !getPermissionNames) return null;
      return (
        <PermissionSearchFilter
          column={column}
          table={table}
          getPermissionNames={getPermissionNames}
        />
      );
    }
    default:
      return null;
  }
}

/** Column header with sort toggle and optional per-column filter popover */
export function DataTableColumnHeader<TData, TValue>({
  column,
  table,
  title,
  className,
}: DataTableColumnHeaderProps<TData, TValue>) {
  const filterMeta = column.columnDef.meta?.filterMeta;
  const description = column.columnDef.meta?.description;
  const isFiltered = column.getIsFiltered();

  /** Render the appropriate sort direction icon */
  function renderSortIcon() {
    if (!column.getCanSort()) return null;

    const sorted = column.getIsSorted();
    if (sorted === "asc") return <ArrowUp className="ml-1 h-3.5 w-3.5" />;
    if (sorted === "desc") return <ArrowDown className="ml-1 h-3.5 w-3.5" />;
    return <ArrowUpDown className="ml-1 h-3.5 w-3.5 text-muted-foreground/50" />;
  }

  return (
    <div className={cn("flex items-center gap-1", className)}>
      {/* Sort toggle: clickable title area */}
      {column.getCanSort() ? (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-3 h-8 px-2"
          title={description}
          onClick={() => column.toggleSorting()}
        >
          <span>{title}</span>
          {renderSortIcon()}
        </Button>
      ) : (
        <span className="text-sm font-medium" title={description}>{title}</span>
      )}

      {/* Filter popover: only rendered when column has filter metadata */}
      {filterMeta && (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                "h-7 w-7",
                isFiltered
                  ? "text-foreground"
                  : "text-muted-foreground"
              )}
              aria-label={`Filter ${title}`}
            >
              <ListFilter
                className={cn(
                  "h-3.5 w-3.5",
                  isFiltered && "fill-current"
                )}
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className={cn(
            "p-3",
            filterMeta.filterVariant === "credential" ? "w-64"
              : filterMeta.filterVariant === "date-range" ? "w-auto"
              : filterMeta.filterVariant === "owner-search" ? "w-64"
              : filterMeta.filterVariant === "permission-search" ? "w-72"
              : "w-56"
          )}>
            <FilterContent
              filterMeta={filterMeta}
              column={column as unknown as Column<unknown, unknown>}
              table={table as unknown as Table<unknown> | undefined}
            />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
