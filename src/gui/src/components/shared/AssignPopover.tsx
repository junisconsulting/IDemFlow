import { useState, type ReactNode } from "react";
import { Loader2, Search, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useOwnerSearch } from "@/hooks/useOwnerSearch";
import { searchTerm } from "@/hooks/useDebouncedGraphSearch";
import type { OwnerCandidate } from "@/hooks/useOwnerSearch";

/** One currently assigned principal shown in the popover list. */
export interface AssignedEntry {
  id: string;
  displayName: string;
  userPrincipalName: string;
}

interface AssignPopoverProps {
  /** Uppercase section label in the header (e.g. "Owners", "Manager"). */
  headerLabel: string;
  /** Display name of the resource/user whose assignment is being edited. */
  targetName: string;
  /** Content of the clickable table cell that opens the popover. */
  trigger: ReactNode;
  triggerAriaLabel: string;
  /** Currently assigned principal(s) — empty array when none. */
  assigned: AssignedEntry[];
  /** Message when nothing is assigned (e.g. "No owners assigned."). */
  emptyAssignedText: string;
  /** Label above the search box (e.g. "Add owner", "Change manager"). */
  addLabel: string;
  /** Message when all search matches are filtered out as already assigned. */
  noMatchesText: string;
  /** Extra ids to hide from results (e.g. the target user itself). */
  excludeIds?: string[];
  /**
   * Domain add/remove actions. Both resolve to true on success (the shell
   * then clears the search / stops the spinner) and false on failure —
   * the caller owns its toasts, the shell owns the pending state.
   */
  onAdd: (candidate: OwnerCandidate) => Promise<boolean>;
  onRemove: (entry: AssignedEntry) => Promise<boolean>;
}

/**
 * Click-to-open popover shell for managing principal assignments (owners,
 * manager, sponsor) on a directory resource: shows the current value(s)
 * with inline remove buttons plus a typeahead search for adding/replacing.
 * One shared shell so every assignment cell looks and behaves identically;
 * the trigger content, labels and Graph actions are injected per domain.
 *
 * Search is powered by useOwnerSearch, which returns enabled member users
 * only — exactly the pool of valid owners/managers/sponsors.
 */
export function AssignPopover({
  headerLabel,
  targetName,
  trigger,
  triggerAriaLabel,
  assigned,
  emptyAssignedText,
  addLabel,
  noMatchesText,
  excludeIds,
  onAdd,
  onRemove,
}: AssignPopoverProps) {
  const [open, setOpen] = useState(false);
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null);
  const [pendingAddId, setPendingAddId] = useState<string | null>(null);

  const { query, setQuery, results, isSearching, clear } = useOwnerSearch();

  const handleAdd = async (candidate: OwnerCandidate) => {
    setPendingAddId(candidate.id);
    try {
      if (await onAdd(candidate)) clear();
    } finally {
      setPendingAddId(null);
    }
  };

  const handleRemove = async (entry: AssignedEntry) => {
    setPendingRemoveId(entry.id);
    try {
      await onRemove(entry);
    } finally {
      setPendingRemoveId(null);
    }
  };

  // Hide already-assigned principals (and e.g. the target user itself)
  // from the search results — they are already shown above the search box.
  const excluded = new Set<string>([
    ...assigned.map((a) => a.id),
    ...(excludeIds ?? []),
  ]);
  const filteredResults = results.filter((r) => !excluded.has(r.id));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 -mx-1.5 -my-0.5 text-left transition-colors hover:bg-muted/60"
          aria-label={triggerAriaLabel}
        >
          {trigger}
        </button>
      </PopoverTrigger>

      <PopoverContent
        className="w-[360px] p-0"
        align="start"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="border-b px-4 py-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {headerLabel}
          </p>
          <p className="truncate text-sm font-medium">{targetName}</p>
        </div>

        {/* Current assignment(s) with inline remove */}
        <div className="max-h-48 overflow-y-auto px-2 py-2">
          {assigned.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              {emptyAssignedText}
            </p>
          ) : (
            assigned.map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {entry.displayName}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {entry.userPrincipalName}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={() => handleRemove(entry)}
                  disabled={pendingRemoveId === entry.id}
                  aria-label={`Remove ${entry.displayName}`}
                >
                  {pendingRemoveId === entry.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                </Button>
              </div>
            ))
          )}
        </div>

        <Separator />

        {/* Assign / change section */}
        <div className="space-y-2 p-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <UserPlus className="h-3.5 w-3.5" />
            <span>{addLabel}</span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type at least 2 characters..."
              className="h-8 pl-7 text-sm"
              autoFocus
            />
          </div>

          {/* Search results */}
          {searchTerm(query).length >= 2 && (
            <div className="max-h-48 overflow-y-auto rounded-md border">
              {isSearching ? (
                <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Searching...
                </div>
              ) : filteredResults.length === 0 ? (
                <p className="px-3 py-3 text-center text-xs text-muted-foreground">
                  {results.length === 0 ? "No users found." : noMatchesText}
                </p>
              ) : (
                filteredResults.map((user) => (
                  <button
                    key={user.id}
                    type="button"
                    className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted/50 disabled:opacity-50"
                    onClick={() => handleAdd(user)}
                    disabled={pendingAddId === user.id}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {user.displayName}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {user.userPrincipalName}
                      </p>
                    </div>
                    {pendingAddId === user.id && (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
                    )}
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
