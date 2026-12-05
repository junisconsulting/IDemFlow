/**
 * Hook that manages column visibility state with localStorage persistence.
 *
 * Reads saved preferences on mount and merges them over the provided
 * defaults (see mergeVisibility). Writes changes back on every state update.
 *
 * Keys follow the pattern: "entra-admin:column-visibility:{tableName}"
 */

import { useState, useCallback } from "react";
import type { ColumnFiltersState, VisibilityState, OnChangeFn } from "@tanstack/react-table";

/** Build the full localStorage key from a table-specific name */
function storageKey(tableName: string): string {
  return `entra-admin:column-visibility:${tableName}`;
}

/** Safely read and parse column visibility from localStorage */
function readFromStorage(tableName: string): VisibilityState | null {
  try {
    const raw = localStorage.getItem(storageKey(tableName));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as VisibilityState;
  } catch {
    return null;
  }
}

/**
 * Merge saved preferences over the defaults.
 *
 * Stored choices win per column, but defaults fill in every column the admin
 * has never decided on — including columns ADDED since they last saved. A
 * plain `stored ?? defaults` would drop those, and TanStack treats a missing
 * key as visible, so a new hidden-by-default column would appear for exactly
 * the admins who have used the Columns menu before.
 */
export function mergeVisibility(
  stored: VisibilityState | null,
  defaults: VisibilityState
): VisibilityState {
  return stored ? { ...defaults, ...stored } : defaults;
}

/** Safely write column visibility to localStorage */
function writeToStorage(tableName: string, state: VisibilityState) {
  try {
    localStorage.setItem(storageKey(tableName), JSON.stringify(state));
  } catch {
    // localStorage unavailable — ignore silently
  }
}

/**
 * Manage column visibility with automatic localStorage persistence.
 *
 * @param tableName - Unique table identifier used as the storage key
 * @param defaults - Default visibility state (columns hidden by default)
 * @returns [state, onChange, key] — ready to plug into useReactTable
 */
export function useColumnVisibility(
  tableName: string,
  defaults: VisibilityState = {}
): [VisibilityState, OnChangeFn<VisibilityState>, string] {
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(
    () => mergeVisibility(readFromStorage(tableName), defaults)
  );

  /** Update state and persist to localStorage */
  const onColumnVisibilityChange: OnChangeFn<VisibilityState> = useCallback(
    (updaterOrValue) => {
      setColumnVisibility((prev) => {
        const next =
          typeof updaterOrValue === "function"
            ? updaterOrValue(prev)
            : updaterOrValue;
        writeToStorage(tableName, next);
        return next;
      });
    },
    [tableName]
  );

  return [columnVisibility, onColumnVisibilityChange, storageKey(tableName)];
}

/**
 * The visibility to render: a column the list is filtered by is shown while the filter holds, so
 * the rows show what picked them (the start page's "Assign sponsor" opened guests without a
 * sponsor and no Sponsor column). Never stored: the admin's own choice returns with the filter gone.
 */
export function withFilteredColumnsShown(visibility: VisibilityState, filters: ColumnFiltersState): VisibilityState {
  const hidden = filters.filter((f) => visibility[f.id] === false);
  return hidden.length === 0 ? visibility : { ...visibility, ...Object.fromEntries(hidden.map((f) => [f.id, true])) };
}
