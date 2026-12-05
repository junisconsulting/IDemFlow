import { useState } from "react";
import type { ReactNode } from "react";
import { Check, ChevronsUpDown, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Contract every debounced search hook (useUserSearch, useGroupSearch, …) fulfils. */
interface SearchHookResult<T> {
  setQuery: (query: string) => void;
  results: T[];
  isSearching: boolean;
}

interface AsyncSearchComboboxProps<T extends { id: string; displayName: string }> {
  value: T | null;
  onChange: (item: T | null) => void;
  /**
   * The debounced search hook backing this combobox. Must be a stable
   * module-level hook reference (rules of hooks) — the component calls
   * it once per render like any other hook.
   */
  useSearch: () => SearchHookResult<T>;
  /** Trigger text while nothing is selected. */
  placeholder: string;
  /** Placeholder inside the search input. */
  inputPlaceholder: string;
  /** Message when the search returned no results. */
  emptyText: string;
  /** Optional secondary line per result (e.g. the user's UPN). */
  itemDetail?: (item: T) => string | undefined;
  /**
   * Optional badge rendered beside the name (e.g. the principal kind), for
   * pickers whose results come from more than one collection and would
   * otherwise be indistinguishable.
   */
  itemBadge?: (item: T) => ReactNode;
  /** Locks the picker (e.g. while the surrounding form is submitting). */
  disabled?: boolean;
}

/**
 * Async search combobox for picking one directory object (user, group, …)
 * via a debounced Graph search. One shared shell so every picker looks
 * and behaves identically; the search hook and labels are injected per
 * call site. Includes a clear button once a value is selected.
 */
export function AsyncSearchCombobox<T extends { id: string; displayName: string }>({
  value,
  onChange,
  useSearch,
  placeholder,
  inputPlaceholder,
  emptyText,
  itemDetail,
  itemBadge,
  disabled,
}: AsyncSearchComboboxProps<T>) {
  const [open, setOpen] = useState(false);
  const { setQuery, results, isSearching } = useSearch();

  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            className="w-full justify-between"
          >
            {value ? (
              <span className="truncate">{value.displayName}</span>
            ) : (
              <span className="text-muted-foreground">{placeholder}</span>
            )}
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[400px] p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput
              placeholder={inputPlaceholder}
              onValueChange={(search) => setQuery(search)}
            />
            <CommandList>
              {isSearching ? (
                <div className="flex items-center justify-center py-6">
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                  <span className="ml-2 text-sm text-muted-foreground">
                    Searching...
                  </span>
                </div>
              ) : (
                <>
                  <CommandEmpty>{emptyText}</CommandEmpty>
                  <CommandGroup>
                    {results.map((item) => {
                      const detail = itemDetail?.(item);
                      return (
                        <CommandItem
                          key={item.id}
                          value={item.id}
                          onSelect={() => {
                            onChange(item);
                            setOpen(false);
                          }}
                        >
                          <Check
                            className={cn(
                              "mr-2 h-4 w-4",
                              value?.id === item.id ? "opacity-100" : "opacity-0"
                            )}
                          />
                          <div className="flex min-w-0 flex-col">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">
                                {item.displayName}
                              </span>
                              {itemBadge?.(item)}
                            </span>
                            {detail && (
                              <span className="text-xs text-muted-foreground">
                                {detail}
                              </span>
                            )}
                          </div>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {/* Clear button */}
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onChange(null)}
          disabled={disabled}
          className="shrink-0"
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
