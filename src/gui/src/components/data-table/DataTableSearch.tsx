/**
 * Global search input for the DataTable.
 *
 * Provides a debounced text input with a search icon, matching the existing
 * search input patterns used elsewhere in the application. The 300ms debounce
 * avoids excessive re-renders while the admin types.
 *
 * This is a controlled component — the parent owns the search state and passes
 * it to TanStack Table's globalFilter. The debounce is handled internally so
 * the parent receives already-debounced values.
 */

import { useState, useEffect, useRef } from "react";
import { Search } from "lucide-react";

import { Input } from "@/components/ui/input";

interface DataTableSearchProps {
  /** Current search value (from parent state) */
  value: string;
  /** Callback fired with the debounced search value */
  onChange: (value: string) => void;
  /** Placeholder text for the search input */
  placeholder?: string;
}

/** Debounced search input with search icon for global table filtering */
export function DataTableSearch({
  value,
  onChange,
  placeholder = "Search...",
}: DataTableSearchProps) {
  const [localValue, setLocalValue] = useState(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Sync local state when the external value changes (e.g., programmatic clear) */
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  /** Debounce: wait 300ms after the admin stops typing before notifying the parent */
  useEffect(() => {
    timerRef.current = setTimeout(() => {
      onChange(localValue);
    }, 300);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [localValue, onChange]);

  return (
    <div className="relative w-full max-w-sm">
      <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={localValue}
        onChange={(e) => setLocalValue(e.target.value)}
        placeholder={placeholder}
        className="pl-8"
        aria-label="Search"
      />
    </div>
  );
}
