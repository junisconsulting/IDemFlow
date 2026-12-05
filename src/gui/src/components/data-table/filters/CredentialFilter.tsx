/**
 * Compound credential filter with two dimensions: credential type and status.
 *
 * Admins can filter apps by which credential types they have (Secrets,
 * Certificates, Federated) AND by credential status (Expired, Expiring, Active).
 * The filter uses AND logic between dimensions: an app must have at least one
 * credential matching ANY selected type AND ANY selected status.
 *
 * A separate "No credentials" toggle shows apps with zero credentials.
 */

import type { Column } from "@tanstack/react-table";

import { Checkbox } from "@/components/ui/checkbox";
import type { CredentialFilterValue } from "@/components/data-table/types";

interface CredentialFilterProps {
  /** The TanStack Table column instance to filter */
  column: Column<unknown, unknown>;
}

/** Empty filter value — no filter applied */
const EMPTY: CredentialFilterValue = { types: [], statuses: [], noCredentials: false };

/** Compound credential filter with type and status sections */
export function CredentialFilter({ column }: CredentialFilterProps) {
  const meta = column.columnDef.meta?.filterMeta;
  if (!meta || meta.filterVariant !== "credential") return null;

  const current = (column.getFilterValue() as CredentialFilterValue) ?? EMPTY;

  /** Update filter value, clearing the filter entirely when nothing is selected */
  function update(next: CredentialFilterValue) {
    if (next.types.length === 0 && next.statuses.length === 0 && !next.noCredentials) {
      column.setFilterValue(undefined);
    } else {
      column.setFilterValue(next);
    }
  }

  /** Toggle a credential type in the selection */
  function toggleType(value: string) {
    const types = current.types.includes(value)
      ? current.types.filter((t) => t !== value)
      : [...current.types, value];
    update({ ...current, types });
  }

  /** Toggle a credential status in the selection; a hand-set status uses the default 30-day window */
  function toggleStatus(value: string) {
    const statuses = current.statuses.includes(value)
      ? current.statuses.filter((s) => s !== value)
      : [...current.statuses, value];
    update({ ...current, statuses, expiringWithinDays: undefined });
  }

  /** Toggle the "No credentials" option */
  function toggleNoCredentials() {
    update({ ...current, noCredentials: !current.noCredentials });
  }

  /** Reset the entire filter */
  function handleClear() {
    column.setFilterValue(undefined);
  }

  return (
    <div className="space-y-3">
      {/* Credential type section */}
      <div>
        <p className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
          Type
        </p>
        <div className="space-y-1">
          {meta.typeOptions.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent"
            >
              <Checkbox
                checked={current.types.includes(option.value)}
                onCheckedChange={() => toggleType(option.value)}
                aria-label={option.label}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Credential status section */}
      <div>
        <p className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
          Status
        </p>
        <div className="space-y-1">
          {meta.statusOptions.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent"
            >
              <Checkbox
                checked={current.statuses.includes(option.value)}
                onCheckedChange={() => toggleStatus(option.value)}
                aria-label={option.label}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Separator + No credentials toggle */}
      <div className="border-t pt-2">
        <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent">
          <Checkbox
            checked={current.noCredentials}
            onCheckedChange={toggleNoCredentials}
            aria-label="No credentials"
          />
          <span>No credentials</span>
        </label>
      </div>

      {/* Clear button */}
      <button
        type="button"
        className="w-full text-xs text-center text-muted-foreground hover:text-foreground transition-colors"
        onClick={handleClear}
      >
        Clear
      </button>
    </div>
  );
}
