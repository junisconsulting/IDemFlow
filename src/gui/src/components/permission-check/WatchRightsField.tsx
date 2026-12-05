import { useMemo, useState } from "react";
import { Info, KeyRound, Plus, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RightsSelector } from "@/components/permission-check/RightsSelector";
import { useTenantContext } from "@/contexts/TenantContext";
import { parseWatchSelection, removeWatchedRight, serializeWatchSelection } from "@/lib/access/permissionWatch";
import type { PermissionCheckRequest } from "@/types/permissionCheck";

interface WatchRightsFieldProps {
  /** Stored value: the watch's entries as a JSON list of Permission Check requests */
  value: string;
  onChange: (value: string) => void;
}

/**
 * The "Watched rights" parameter of a Permission Watch: a list of entries,
 * each the permissions of one API or a set of Entra roles, picked with the
 * same selector as Permission Check. Every right is listed and can be
 * removed on its own; more rights of an API already watched come in as a
 * further entry. Either way nothing re-alerts: the existing holders of a
 * re-added right count as already known.
 *
 * Rights are picked in the HOME tenant only: the backend runs every watch
 * there, and an API's service principal id from another tenant would match
 * nothing — the watch would fail on its first read.
 */
export function WatchRightsField({ value, onChange }: WatchRightsFieldProps) {
  const entries = useMemo(() => parseWatchSelection(value), [value]);
  // The picker opens on demand, and on its own while nothing is selected —
  // derived, so a value that arrives after the first render still counts.
  const [adding, setAdding] = useState(false);
  const showPicker = adding || entries.length === 0;
  const { activeTenant } = useTenantContext();
  const inHomeTenant = activeTenant?.isHomeTenant !== false;

  const save = (next: PermissionCheckRequest[]) => onChange(serializeWatchSelection(next));

  return (
    <div className="space-y-3">
      {entries.length === 0 ? (
        <p className="text-xs italic text-muted-foreground">No rights selected yet.</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry, i) => {
            const isApi = entry.category === "apiPermissions";
            const names = isApi ? entry.permissions.map((p) => p.name) : entry.roles.map((r) => r.displayName);
            const Icon = isApi ? KeyRound : ShieldCheck;
            return (
              <li key={i} className="flex items-start gap-3 rounded-md border px-3 py-2">
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {isApi ? entry.resource.displayName : "Entra roles"}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {names.length} {isApi ? "permission" : "role"}
                      {names.length === 1 ? "" : "s"}
                    </span>
                  </p>
                  <ul className="mt-1 flex flex-wrap gap-1">
                    {names.map((name, k) => (
                      <li
                        key={name}
                        className={`inline-flex items-center gap-0.5 rounded border py-0.5 pl-1.5 pr-0.5 text-xs text-muted-foreground ${isApi ? "font-mono" : ""}`}
                      >
                        {name}
                        <button
                          type="button"
                          className="rounded p-0.5 hover:bg-muted hover:text-foreground"
                          aria-label={`Stop watching ${name}`}
                          onClick={() => save(removeWatchedRight(entries, i, k))}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label={`Remove ${isApi ? entry.resource.displayName : "Entra roles"}`}
                  onClick={() => save(entries.filter((_, j) => j !== i))}
                >
                  <X className="h-4 w-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {!inHomeTenant ? (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          A watch runs in the home tenant. Switch to it to pick rights.
        </p>
      ) : showPicker ? (
        <div className="rounded-md border p-4">
          <RightsSelector>
            {(selection) => (
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={!selection}
                  onClick={() => {
                    if (!selection) return;
                    save([...entries, selection]);
                    setAdding(false);
                  }}
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add to watch
                </Button>
                {entries.length > 0 && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
                    Cancel
                  </Button>
                )}
              </div>
            )}
          </RightsSelector>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setAdding(true)}>
          <Plus className="h-3.5 w-3.5" />
          Add rights
        </Button>
      )}
    </div>
  );
}
