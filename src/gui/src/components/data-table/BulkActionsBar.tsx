import type { LucideIcon } from "lucide-react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A single bulk action rendered as a button in the bar */
export interface BulkAction {
  /** Unique identifier */
  id: string;
  /** Button label */
  label: string;
  /** Lucide icon displayed before the label */
  icon: LucideIcon;
  /** Called when the button is clicked */
  onClick: () => void;
  /** Button variant — use "destructive" for delete actions */
  variant?: "default" | "outline" | "destructive" | "secondary" | "ghost";
  /** Whether the action is disabled (e.g., while running) */
  disabled?: boolean;
}

interface BulkActionsBarProps {
  /** Number of currently selected rows */
  selectedCount: number;
  /** Total number of filtered rows (used in the selection label) */
  totalCount: number;
  /** The bulk actions to offer */
  actions: BulkAction[];
  /** Called when the admin clicks "Clear selection" */
  onClearSelection: () => void;
}

/**
 * Floating action bar that appears above a table when the admin has
 * selected one or more rows. Shows the selection count, a set of bulk
 * action buttons, and a clear-selection button.
 *
 * The bar is rendered unconditionally by the parent — it just returns
 * null when nothing is selected, so callers can drop it into their
 * layout without wrapping it in a conditional.
 */
export function BulkActionsBar({
  selectedCount,
  totalCount,
  actions,
  onClearSelection,
}: BulkActionsBarProps) {
  if (selectedCount === 0) return null;

  return (
    <div className="flex flex-col gap-3 rounded-md border border-primary/30 bg-primary/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3 text-sm">
        <span className="font-medium text-foreground">
          {selectedCount} of {totalCount} selected
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={onClearSelection}
          className="h-7 px-2 text-xs"
        >
          <X className="mr-1 h-3.5 w-3.5" />
          Clear
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <Button
              key={action.id}
              variant={action.variant ?? "outline"}
              size="sm"
              onClick={action.onClick}
              disabled={action.disabled}
            >
              <Icon className="h-4 w-4" />
              {action.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
