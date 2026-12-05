/**
 * Text input filter for a single DataTable column.
 *
 * Renders a text input with 300ms debounce so the table does not re-filter
 * on every keystroke. The admin types a search term and the column filters
 * to rows containing that text (case-insensitive, handled by the filter function).
 */

import { useState, useEffect, useRef } from "react";
import type { Column } from "@tanstack/react-table";

import { Input } from "@/components/ui/input";

interface TextFilterProps {
  /** The TanStack Table column instance to filter */
  column: Column<unknown, unknown>;
}

/** Debounced text input that drives a column's text filter */
export function TextFilter({ column }: TextFilterProps) {
  const currentValue = (column.getFilterValue() as string) ?? "";
  const [localValue, setLocalValue] = useState(currentValue);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Sync local state when the filter is cleared externally (e.g., "Clear all" button) */
  useEffect(() => {
    setLocalValue(currentValue);
  }, [currentValue]);

  /** Debounce: wait 300ms after the admin stops typing before applying the filter */
  useEffect(() => {
    timerRef.current = setTimeout(() => {
      column.setFilterValue(localValue || undefined);
    }, 300);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [localValue, column]);

  return (
    <Input
      placeholder="Filter..."
      value={localValue}
      onChange={(e) => setLocalValue(e.target.value)}
      className="h-8 w-full"
      aria-label={`Filter by ${column.columnDef.meta?.displayName ?? column.id}`}
    />
  );
}
