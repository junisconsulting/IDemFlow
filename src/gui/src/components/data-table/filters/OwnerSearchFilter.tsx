/**
 * Owner search filter with autocomplete suggestions.
 *
 * Admins type an owner name and see matching suggestions derived from
 * all owners across the dataset. Selected owners are shown as chips.
 * Also includes a "No owner" toggle for apps without any owner.
 *
 * The suggestion list is computed from the column's faceted row model
 * so it respects other active filters automatically.
 */

import { useState, useMemo } from "react";
import type { Column, Table } from "@tanstack/react-table";
import { X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";

/** Filter value: selected owner display names + "no owner" toggle */
export interface OwnerSearchFilterValue {
  names: string[];
  noOwner: boolean;
}

interface OwnerSearchFilterProps {
  /** The TanStack Table column instance */
  column: Column<unknown, unknown>;
  /** The TanStack Table instance — needed to extract all owner names from data */
  table: Table<unknown>;
  /** Function to extract owner names from a row's original data */
  getOwnerNames: (row: unknown) => string[];
}

/** Autocomplete search filter for owner names with multi-select */
export function OwnerSearchFilter({ column, table, getOwnerNames }: OwnerSearchFilterProps) {
  const [search, setSearch] = useState("");

  const current = (column.getFilterValue() as OwnerSearchFilterValue | undefined) ?? {
    names: [],
    noOwner: false,
  };

  /** Collect all unique owner names from the full (unfiltered) dataset */
  const allOwnerNames = useMemo(() => {
    const names = new Set<string>();
    for (const row of table.getCoreRowModel().rows) {
      for (const name of getOwnerNames(row.original)) {
        names.add(name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [table, getOwnerNames]);

  /** Filter suggestions by the current search text */
  const suggestions = useMemo(() => {
    if (!search) return [];
    const lower = search.toLowerCase();
    return allOwnerNames
      .filter(
        (name) =>
          name.toLowerCase().includes(lower) && !current.names.includes(name)
      )
      .slice(0, 8);
  }, [search, allOwnerNames, current.names]);

  /** Update the filter value, clearing it when empty */
  function update(next: OwnerSearchFilterValue) {
    if (next.names.length === 0 && !next.noOwner) {
      column.setFilterValue(undefined);
    } else {
      column.setFilterValue(next);
    }
  }

  /** Add an owner name to the selection */
  function selectOwner(name: string) {
    update({ ...current, names: [...current.names, name] });
    setSearch("");
  }

  /** Remove an owner name from the selection */
  function removeOwner(name: string) {
    update({ ...current, names: current.names.filter((n) => n !== name) });
  }

  /** Toggle the "No owner" checkbox */
  function toggleNoOwner() {
    update({ ...current, noOwner: !current.noOwner });
  }

  return (
    <div className="space-y-2">
      {/* Search input */}
      <Input
        placeholder="Search owner..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-8 text-sm"
        aria-label="Search owner name"
      />

      {/* Autocomplete suggestions */}
      {suggestions.length > 0 && (
        <div className="max-h-[160px] overflow-y-auto rounded-md border">
          {suggestions.map((name) => (
            <button
              key={name}
              type="button"
              className="w-full px-2 py-1.5 text-left text-sm hover:bg-accent truncate"
              onClick={() => selectOwner(name)}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      {/* No results hint */}
      {search && suggestions.length === 0 && (
        <p className="text-xs text-muted-foreground px-1">No matching owners</p>
      )}

      {/* Selected owner chips */}
      {current.names.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {current.names.map((name) => (
            <Badge key={name} variant="secondary" className="gap-1 pr-1 text-xs">
              {name}
              <button
                type="button"
                className="rounded-sm p-0.5 hover:bg-accent"
                onClick={() => removeOwner(name)}
                aria-label={`Remove ${name}`}
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}

      {/* No owner toggle */}
      <div className="border-t pt-2">
        <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent">
          <Checkbox
            checked={current.noOwner}
            onCheckedChange={toggleNoOwner}
            aria-label="Show apps with no owner"
          />
          <span>No owner</span>
        </label>
      </div>

      {/* Clear */}
      {(current.names.length > 0 || current.noOwner) && (
        <button
          type="button"
          className="w-full text-xs text-center text-muted-foreground hover:text-foreground transition-colors"
          onClick={() => {
            column.setFilterValue(undefined);
            setSearch("");
          }}
        >
          Clear
        </button>
      )}
    </div>
  );
}
