/**
 * Reusable chip-input for naming convention values (suffixes, prefixes,
 * allowlists).
 *
 * Behaviour:
 *   - Admin types a value, presses Enter or comma to commit it as a chip
 *   - Each chip is removable via an X button or Backspace on empty input
 *   - Validation runs on commit AND on every keystroke (border colour +
 *     inline error message), so the admin sees feedback before pressing Enter
 *   - Duplicates are rejected silently (no value added, brief shake feedback)
 *
 * The component is intentionally generic — admin account suffixes, group
 * prefixes, and app registration suffixes all reuse the same control by
 * passing different `validate` callbacks and placeholders.
 */

import { useState } from "react";
import type { KeyboardEvent } from "react";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface NamingConventionInputProps {
  /** Current list of committed values */
  value: string[];
  /** Called when the admin commits or removes a chip */
  onChange: (next: string[]) => void;
  /** Placeholder shown in the empty input */
  placeholder?: string;
  /**
   * Per-token validator. Return `null` if valid, an error string otherwise.
   * Runs both live (for the border/error UI) and on commit (to block
   * invalid values from being added).
   */
  validate?: (token: string) => string | null;
  /** Disables interaction (used for the Coming-Soon stub sections) */
  disabled?: boolean;
  /** Optional minimum number of chips — guards against emptying the list. */
  minItems?: number;
  /** Optional aria-label for accessibility */
  ariaLabel?: string;
}

export function NamingConventionInput({
  value,
  onChange,
  placeholder,
  validate,
  disabled,
  minItems,
  ariaLabel,
}: NamingConventionInputProps) {
  const [draft, setDraft] = useState("");
  const [liveError, setLiveError] = useState<string | null>(null);

  // Re-validate the in-flight token whenever it changes so the admin sees
  // the error before pressing Enter. Don't show an error for the empty
  // string — that's the resting state, not a violation.
  const handleDraftChange = (next: string) => {
    setDraft(next);
    if (!next || !validate) {
      setLiveError(null);
      return;
    }
    setLiveError(validate(next));
  };

  const commitDraft = () => {
    const token = draft.trim();
    if (!token) return;

    // Validate the final token before adding — covers both invalid chars
    // and duplicates. Duplicates produce a transient error message that
    // clears as soon as the admin edits the draft.
    const error = validate?.(token) ?? null;
    if (error) {
      setLiveError(error);
      return;
    }
    if (value.includes(token)) {
      setLiveError(`"${token}" is already in the list.`);
      return;
    }

    onChange([...value, token]);
    setDraft("");
    setLiveError(null);
  };

  const removeAt = (index: number) => {
    // Guard against falling below the minimum — typically used to keep
    // the admin-account suffix list non-empty.
    if (minItems !== undefined && value.length <= minItems) return;
    const next = value.filter((_, i) => i !== index);
    onChange(next);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitDraft();
    } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
      // Backspace on an empty input removes the last chip — matches
      // typical multi-value input UX (tag inputs in GitHub, Linear, etc.).
      e.preventDefault();
      removeAt(value.length - 1);
    }
  };

  return (
    <div className="space-y-1.5">
      <div
        className={cn(
          "flex flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 min-h-10 transition-colors",
          liveError && "border-destructive focus-within:ring-destructive/20",
          !liveError && "focus-within:ring-2 focus-within:ring-ring/30",
          disabled && "opacity-60 cursor-not-allowed",
        )}
      >
        {value.map((token, index) => {
          const canRemove =
            !disabled && (minItems === undefined || value.length > minItems);
          return (
            <Badge
              key={`${token}-${index}`}
              variant="secondary"
              className="gap-1 pl-2 pr-1 font-mono text-xs"
            >
              {token}
              {canRemove && (
                <button
                  type="button"
                  onClick={() => removeAt(index)}
                  className="ml-0.5 rounded-sm hover:bg-muted-foreground/20 focus:outline-none focus:ring-1 focus:ring-ring"
                  aria-label={`Remove ${token}`}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </Badge>
          );
        })}

        <Input
          value={draft}
          onChange={(e) => handleDraftChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={commitDraft}
          placeholder={value.length === 0 ? placeholder : ""}
          disabled={disabled}
          aria-label={ariaLabel}
          className="flex-1 min-w-[120px] border-0 bg-transparent p-0 h-6 focus-visible:ring-0 shadow-none text-sm"
        />
      </div>

      {liveError && (
        <p className="text-xs text-destructive">{liveError}</p>
      )}
    </div>
  );
}
