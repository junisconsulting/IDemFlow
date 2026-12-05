/**
 * Text filter with an additional "show empty only" checkbox.
 * Used for columns like Manager and Sponsor where admins want to
 * quickly find users with no value assigned ("No Manager", "No Sponsor").
 */

import { useState, useEffect, useRef } from "react";
import type { Column } from "@tanstack/react-table";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { TextWithEmptyFilterValue } from "@/components/data-table/types";

interface TextWithEmptyFilterProps {
  column: Column<unknown, unknown>;
  /** Label for the "show empty" checkbox (e.g., "No Manager", "No Sponsor") */
  emptyLabel: string;
}

/** Text input with "show empty only" checkbox for identifying gaps */
export function TextWithEmptyFilter({
  column,
  emptyLabel,
}: TextWithEmptyFilterProps) {
  const currentValue = (column.getFilterValue() as TextWithEmptyFilterValue) ?? {
    text: "",
    showEmptyOnly: false,
  };
  const [localText, setLocalText] = useState(currentValue.text);
  const [showEmptyOnly, setShowEmptyOnly] = useState(currentValue.showEmptyOnly);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Sync local state when the filter is cleared externally */
  useEffect(() => {
    setLocalText(currentValue.text);
    setShowEmptyOnly(currentValue.showEmptyOnly);
  }, [currentValue.text, currentValue.showEmptyOnly]);

  /** Debounce text input — 300ms */
  useEffect(() => {
    timerRef.current = setTimeout(() => {
      const hasFilter = localText.length > 0 || showEmptyOnly;
      column.setFilterValue(
        hasFilter ? { text: localText, showEmptyOnly } : undefined
      );
    }, 300);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [localText, showEmptyOnly, column]);

  /** Toggle the checkbox — applies immediately (no debounce needed) */
  const handleToggle = (checked: boolean) => {
    setShowEmptyOnly(checked);
    // Clear text when switching to empty-only mode
    if (checked) setLocalText("");
    const hasFilter = localText.length > 0 || checked;
    column.setFilterValue(
      hasFilter ? { text: checked ? "" : localText, showEmptyOnly: checked } : undefined
    );
  };

  return (
    <div className="space-y-2">
      <Input
        placeholder="Filter..."
        value={localText}
        onChange={(e) => setLocalText(e.target.value)}
        disabled={showEmptyOnly}
        className="h-8 w-full"
        aria-label={`Filter by ${column.columnDef.meta?.displayName ?? column.id}`}
      />
      <div className="flex items-center gap-2">
        <Checkbox
          id={`empty-${column.id}`}
          checked={showEmptyOnly}
          onCheckedChange={handleToggle}
        />
        <Label
          htmlFor={`empty-${column.id}`}
          className="text-xs cursor-pointer"
        >
          {emptyLabel}
        </Label>
      </div>
    </div>
  );
}
