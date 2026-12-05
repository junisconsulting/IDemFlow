import { useMemo, useState } from "react";
import { Loader2, Plus, Search, ShieldCheck, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAppRegistrationSearch } from "@/hooks/useAppRegistrationSearch";
import { searchTerm } from "@/hooks/useDebouncedGraphSearch";
import type { AppRegistrationCandidate } from "@/hooks/useAppRegistrationSearch";
import { useAppLookupByAppIds } from "@/hooks/useAppLookupByAppIds";

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ExcludedAppsPickerProps {
  /** Stored value: newline-separated appId GUIDs */
  value: string;
  /** Called with the new value when entries are added or removed */
  onChange: (value: string) => void;
}

/**
 * Chip-list + typeahead picker for the orphaned-app-cleanup exclusion list.
 *
 * Stores entries in the newline-separated format the engine expects.
 * Picking an app from the search results adds the app's `appId` GUID
 * (immutable, precise). Display names for stored GUIDs are resolved via a
 * batched Graph lookup so chips are human-readable after a page refresh.
 */
export function ExcludedAppsPicker({ value, onChange }: ExcludedAppsPickerProps) {
  const [open, setOpen] = useState(false);
  const { query, setQuery, results, isSearching, clear } = useAppRegistrationSearch();

  // Parse the stored value into its appIds. Memoised on `value` so the
  // chip list only re-renders when the underlying string actually changes.
  const entries = useMemo<string[]>(() => {
    if (!value) return [];
    return value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }, [value]);

  // Resolve display names for the appIds so chips show readable labels
  // instead of raw GUIDs after a page refresh. Only GUIDs reach the Graph
  // filter; any other line stays a chip the engine refuses to run with.
  const guidEntries = useMemo(() => entries.filter((e) => GUID_REGEX.test(e)), [entries]);
  const { nameMap, isLoading: isResolvingNames } = useAppLookupByAppIds(guidEntries);

  /** Append an appId to the exclusion list (deduped). Used by the search popover. */
  const handleAddCandidate = (candidate: AppRegistrationCandidate) => {
    const lowered = candidate.appId.toLowerCase();
    const existing = entries.some((e) => e.toLowerCase() === lowered);
    if (existing) return;
    const newValue = [...entries, candidate.appId].join("\n");
    onChange(newValue);
    clear();
  };

  /** Remove a single entry from the exclusion list. */
  const handleRemove = (raw: string) => {
    const newValue = entries.filter((e) => e !== raw).join("\n");
    onChange(newValue);
  };

  // Exclude already-added apps from the search results so the admin
  // cannot try to add a duplicate.
  const existingLowered = new Set(entries.map((e) => e.toLowerCase()));
  const filteredResults = results.filter(
    (r) => !existingLowered.has(r.appId.toLowerCase())
  );

  return (
    <div className="space-y-3">
      {/* Current exclusion chips */}
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">
          No apps excluded. Pick apps from the picker below to protect them from cleanup.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {entries.map((appId) => {
            const resolvedName = nameMap[appId.toLowerCase()];
            const label = resolvedName ?? appId;
            const isUnresolvedGuid = !resolvedName;
            return (
              <Tooltip key={appId}>
                <TooltipTrigger asChild>
                  <Badge
                    variant="secondary"
                    className="gap-1.5 pl-2 pr-1 py-1 text-xs font-normal"
                  >
                    <ShieldCheck className="h-3 w-3 text-emerald-600" />
                    <span className={isUnresolvedGuid ? "font-mono" : ""}>
                      {isUnresolvedGuid ? `${label.slice(0, 8)}…` : label}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemove(appId)}
                      className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                      aria-label={`Remove ${label} from exclusion list`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  <div className="text-xs space-y-0.5">
                    <p>
                      <span className="text-muted-foreground">Match: </span>
                      appId (exact)
                    </p>
                    {resolvedName && (
                      <p>
                        <span className="text-muted-foreground">Name: </span>
                        {resolvedName}
                      </p>
                    )}
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {appId}
                    </p>
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
          {isResolvingNames && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Resolving names...
            </span>
          )}
        </div>
      )}

      {/* Search & add popover */}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" />
            Add app to exclusion list
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[360px] p-0"
          align="start"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="border-b px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Protect app from cleanup
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Picked apps are stored by appId — names that change later still match.
            </p>
          </div>

          <div className="space-y-2 p-3">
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

            {searchTerm(query).length >= 2 && (
              <div className="max-h-56 overflow-y-auto rounded-md border">
                {isSearching ? (
                  <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Searching...
                  </div>
                ) : filteredResults.length === 0 ? (
                  <p className="px-3 py-3 text-center text-xs text-muted-foreground">
                    {results.length === 0
                      ? "No apps found."
                      : "All matches are already excluded."}
                  </p>
                ) : (
                  filteredResults.map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted/50"
                      onClick={() => handleAddCandidate(app)}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {app.displayName}
                        </p>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {app.appId}
                        </p>
                      </div>
                      <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
