import { useMemo, useState } from "react";
import { AlertTriangle, Loader2, Mail, Plus, Search, X } from "lucide-react";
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
import { useOwnerSearch } from "@/hooks/useOwnerSearch";
import { searchTerm } from "@/hooks/useDebouncedGraphSearch";
import { useVerifiedDomains } from "@/hooks/useTenantDomain";
import { isOutsideDomains, recipientAddress } from "@/lib/mailRecipients";

/**
 * Pragmatic email shape check. Not RFC 5322 strict — just enough to
 * catch typos like missing "@" or ".tld". Graph/Exchange will reject
 * genuinely invalid addresses at send time with a clearer error.
 */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface RecipientsPickerProps {
  /** Stored value: newline-separated mail addresses */
  value: string;
  /** Called with the new value when entries are added or removed */
  onChange: (value: string) => void;
  /** What one entry is called in the picker's copy, e.g. "fallback recipient" */
  noun?: string;
}

/**
 * Chip-list + typeahead picker for selecting multiple mail recipients.
 *
 * Supports two input modes:
 * 1. Directory search — pick a user from the tenant via /users $search.
 * 2. Manual entry — type a raw mail address (e.g. a team mailbox like
 *    iam-team@contoso.com) that does not exist as a directory user.
 *
 * Entries are stored as newline-separated strings — the automation
 * engine treats each line as a mail recipient regardless of whether it
 * came from the directory or was entered manually.
 */
export function RecipientsPicker({ value, onChange, noun = "recipient" }: RecipientsPickerProps) {
  const [open, setOpen] = useState(false);
  const [manualEmail, setManualEmail] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);
  const { query, setQuery, results, isSearching, clear } = useOwnerSearch();
  const verifiedDomains = useVerifiedDomains();

  /** Parse stored value into individual recipient entries */
  const entries = useMemo<string[]>(() => {
    if (!value) return [];
    return value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }, [value]);

  /** Set of lowercase recipients for fast duplicate checks */
  const existingLowered = useMemo(
    () => new Set(entries.map((e) => e.toLowerCase())),
    [entries],
  );

  /** Append a recipient (a directory user's mail address or a manual one) */
  const handleAdd = (address: string) => {
    const trimmed = address.trim();
    if (!trimmed) return;
    if (existingLowered.has(trimmed.toLowerCase())) return;
    const newValue = [...entries, trimmed].join("\n");
    onChange(newValue);
  };

  /** Remove a single entry */
  const handleRemove = (address: string) => {
    const newValue = entries
      .filter((e) => e !== address)
      .join("\n");
    onChange(newValue);
  };

  /** Add a manually typed mail address after validation */
  const handleAddManual = () => {
    const trimmed = manualEmail.trim();
    if (!trimmed) {
      setManualError("Please enter a mail address.");
      return;
    }
    if (!EMAIL_REGEX.test(trimmed)) {
      setManualError("Not a valid mail address.");
      return;
    }
    if (existingLowered.has(trimmed.toLowerCase())) {
      setManualError("This address is already on the list.");
      return;
    }
    handleAdd(trimmed);
    setManualEmail("");
    setManualError(null);
  };

  /**
   * Search results with the address each would be stored as, minus users
   * already on the list. A user without any mail address stays visible but
   * cannot be picked — silently storing the UPN would bounce at send time.
   */
  const filteredResults = results
    .map((user) => ({ user, address: recipientAddress(user) }))
    .filter(({ address }) => !address || !existingLowered.has(address.toLowerCase()));

  /** Entries that leave the organisation — warned about, never blocked. */
  const outside = entries.filter((e) => isOutsideDomains(e, verifiedDomains));

  return (
    <div className="space-y-3">
      {/* Current recipient chips */}
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">
          No {noun}s configured.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {entries.map((recipient) => (
            <Tooltip key={recipient}>
              <TooltipTrigger asChild>
                <Badge
                  variant="secondary"
                  className="gap-1.5 pl-2 pr-1 py-1 text-xs font-normal"
                >
                  <Mail className="h-3 w-3 text-muted-foreground" />
                  <span>{recipient}</span>
                  <button
                    type="button"
                    onClick={() => handleRemove(recipient)}
                    className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                    aria-label={`Remove ${recipient}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              </TooltipTrigger>
              <TooltipContent>
                <p className="text-xs">{recipient}</p>
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}

      {outside.length > 0 && (
        <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Outside this tenant's verified domains: {outside.join(", ")}. The mail leaves your
            organisation — make sure that is intended.
          </span>
        </p>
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
            Add {noun}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[380px] p-0"
          align="start"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="border-b px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Add {noun}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Pick a directory user or enter a mail address directly.
            </p>
          </div>

          {/* Directory user search */}
          <div className="space-y-2 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Directory user
            </p>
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
                      ? "No users found. Use the field below to add a mail address directly."
                      : "All matches are already added."}
                  </p>
                ) : (
                  filteredResults.map(({ user, address }) => (
                    <button
                      key={user.id}
                      type="button"
                      disabled={!address}
                      className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
                      onClick={() => {
                        if (!address) return;
                        handleAdd(address);
                        clear();
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {user.displayName}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {address ?? "No mail address — enter it manually below"}
                        </p>
                      </div>
                      {address && <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Manual mail address entry — for team mailboxes like iam-team@contoso.com
              that do not exist as directory users. */}
          <div className="border-t space-y-2 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Mail address (not in directory)
            </p>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Mail className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="email"
                  value={manualEmail}
                  onChange={(e) => {
                    setManualEmail(e.target.value);
                    if (manualError) setManualError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddManual();
                    }
                  }}
                  placeholder="iam-team@contoso.com"
                  className="h-8 pl-7 text-sm"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-8 gap-1"
                onClick={handleAddManual}
                disabled={!manualEmail.trim()}
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </Button>
            </div>
            {manualError ? (
              <p className="text-[11px] text-destructive">{manualError}</p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Use this for generic team mailboxes (e.g. distribution lists)
                that are not backed by a user object.
              </p>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
