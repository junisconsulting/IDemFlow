/**
 * Permission multi-select filter with a search box.
 *
 * Shows the full alphabetical list of every API permission granted across
 * all apps (the union, deduplicated), so admins can tick the ones they want
 * to filter by. A search box narrows the list because a tenant can easily
 * accumulate dozens of distinct permissions, and a bulk toggle selects or
 * deselects everything the search currently shows in one click.
 *
 * The option list is faceted from the column's core row model, so it always
 * reflects the actual permissions present in the current dataset. The filter
 * value is a plain string[] of selected permission names.
 */

import { useState, useMemo } from "react";
import type { Column, Table } from "@tanstack/react-table";

import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";

interface PermissionSearchFilterProps {
  /** The TanStack Table column instance */
  column: Column<unknown, unknown>;
  /** The TanStack Table instance — needed to collect all permission names from data */
  table: Table<unknown>;
  /** Function to extract permission names from a row's original data */
  getPermissionNames: (row: unknown) => string[];
}

/** Searchable checkbox multi-select over all permissions in the dataset */
export function PermissionSearchFilter({
  column,
  table,
  getPermissionNames,
}: PermissionSearchFilterProps) {
  const [search, setSearch] = useState("");

  const selected = (column.getFilterValue() as string[] | undefined) ?? [];

  /** Collect every unique permission name across the full dataset, sorted A→Z */
  const allPermissions = useMemo(() => {
    const names = new Set<string>();
    for (const row of table.getCoreRowModel().rows) {
      for (const name of getPermissionNames(row.original)) {
        names.add(name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [table, getPermissionNames]);

  /** Narrow the visible options by the current search text */
  const visible = useMemo(() => {
    if (!search) return allPermissions;
    const lower = search.toLowerCase();
    return allPermissions.filter((name) => name.toLowerCase().includes(lower));
  }, [search, allPermissions]);

  /** Toggle a permission in or out of the selection, clearing when empty */
  function toggle(name: string) {
    const next = selected.includes(name)
      ? selected.filter((n) => n !== name)
      : [...selected, name];
    column.setFilterValue(next.length > 0 ? next : undefined);
  }

  /** True when every permission currently shown is already selected */
  const allVisibleSelected =
    visible.length > 0 && visible.every((name) => selected.includes(name));

  /**
   * Select or deselect all permissions currently shown. Operates only on the
   * search-narrowed list, so selections made under a different search term
   * are preserved — e.g. searching "Sites" and hitting "Select all" keeps an
   * already-selected "Mail.Read" untouched.
   */
  function toggleAllVisible() {
    const visibleSet = new Set(visible);
    const next = allVisibleSelected
      ? selected.filter((name) => !visibleSet.has(name))
      : Array.from(new Set([...selected, ...visible]));
    column.setFilterValue(next.length > 0 ? next : undefined);
  }

  return (
    <div className="space-y-2">
      {/* Search input */}
      <Input
        placeholder="Search permission..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-8 text-sm"
        aria-label="Search permission name"
      />

      {/* Bulk toggle for the visible list + selection summary */}
      {(visible.length > 0 || selected.length > 0) && (
        <div className="flex items-center gap-2 text-xs">
          {visible.length > 0 && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground transition-colors"
              onClick={toggleAllVisible}
            >
              {allVisibleSelected ? "Deselect" : "Select"} all ({visible.length})
            </button>
          )}
          {selected.length > 0 && (
            <span className="ml-auto text-muted-foreground">
              {selected.length} selected ·{" "}
              <button
                type="button"
                className="hover:text-foreground transition-colors"
                onClick={() => {
                  column.setFilterValue(undefined);
                  setSearch("");
                }}
              >
                Clear
              </button>
            </span>
          )}
        </div>
      )}

      {/* Checkbox list of permissions */}
      {visible.length > 0 ? (
        <div className="max-h-[220px] space-y-1 overflow-y-auto">
          {visible.map((name) => (
            <label
              key={name}
              className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent"
            >
              <Checkbox
                checked={selected.includes(name)}
                onCheckedChange={() => toggle(name)}
                aria-label={name}
              />
              <span className="truncate">{name}</span>
            </label>
          ))}
        </div>
      ) : (
        <p className="px-1 text-xs text-muted-foreground">
          {allPermissions.length === 0
            ? "No permissions found"
            : "No matching permissions"}
        </p>
      )}
    </div>
  );
}
