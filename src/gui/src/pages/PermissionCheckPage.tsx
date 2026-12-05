/**
 * Permission Check (/permission-check) — who holds a chosen Entra role or API
 * permission, directly or through a path that lets them take it over.
 *
 * The reverse of the Access Analyzer: the analyzer starts from one identity
 * and lists what it holds; this page starts from rights and lists every user,
 * group and service principal that holds them, with the path spelled out —
 * direct, member of a group, PIM-eligible, owner of the holding object, or a
 * delegated grant on behalf of all users or of one user. Read-only; one API
 * (or a set of roles) per run, in the active tenant. Opened as
 * `?watch={id}` — the button of a Permission Watch mail — it runs every
 * entry of that watch at once and shows its holders in one table.
 *
 * Why a page of its own and not a filter on Enterprise Apps or Tiering → Role
 * Assignments (decided 2026-09-29). The Enterprise Apps permission filter
 * matches permission NAMES only — it cannot tell Microsoft Graph from
 * SharePoint Online, nor an application permission from a delegated one — and
 * that page reads admin consent only, so every per-user consent is missing.
 * Role Assignments lists active assignments without PIM eligibility and
 * without the members behind a group. The paths this page exists for (group
 * members, PIM for Groups, owners of the holding object) fit neither table,
 * which have one row per app and one row per assignment respectively. And
 * Graph's reverse indexes make this page cheaper than the forward sweep over
 * every service principal that Enterprise Apps runs. Both existing filters
 * stay as they are — do not "consolidate" them into this page or back.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Eye, Info, Loader2, Play, ShieldAlert } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  DataTableActiveFilters,
  DataTableColumnVisibility,
  DataTableSearch,
} from "@/components/data-table";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { RightsSelector } from "@/components/permission-check/RightsSelector";
import {
  permissionCheckColumns,
  permissionCheckCsvColumns,
  permissionCheckGlobalFilter,
} from "@/components/permission-check/PermissionCheckColumns";
import { useAutomations } from "@/hooks/useAutomations";
import { useEntityTable } from "@/hooks/useEntityTable";
import { usePermissionCheck } from "@/hooks/usePermissionCheck";
import { useTenantContext } from "@/contexts/TenantContext";
import { countHolders, countWatchedRights, parseWatchSelection } from "@/lib/access/permissionWatch";
import { PERMISSION_WATCH_DEPLOY_PATH, PERMISSION_WATCH_TEMPLATE_ID } from "@/pages/PermissionWatchPage";

/** How many unreadable objects the note names before it summarises the rest. */
const UNREADABLE_SHOWN = 10;

export function PermissionCheckPage() {
  const navigate = useNavigate();
  const { requests, result, isRunning, error, progress, run } = usePermissionCheck();
  // Watches run in the home tenant; a selection from another tenant names
  // service principals that do not exist there.
  const { activeTenant, isLoading: tenantsLoading } = useTenantContext();
  const inHomeTenant = activeTenant?.isHomeTenant !== false;

  // ?watch={id}: the holders of a watch, all its entries in one run.
  const watchId = useSearchParams()[0].get("watch");
  const { automations, isLoading: automationsLoading, error: automationsError } = useAutomations(watchId !== null);
  const watch = watchId
    ? automations.find((a) => a.id === watchId && a.templateId === PERMISSION_WATCH_TEMPLATE_ID)
    : undefined;
  const watchEntries = useMemo(() => (watch ? parseWatchSelection(watch.parameters.rights) : []), [watch]);
  // Which watch the submitted run belongs to — null after a picker run.
  const [runWatchId, setRunWatchId] = useState<string | null>(null);
  // Once per watch, and only where it runs: until the tenant registry has
  // loaded, the home tenant is assumed and may not be the active one.
  const autoRanFor = useRef<string | null>(null);
  useEffect(() => {
    if (!watch || tenantsLoading || !inHomeTenant || autoRanFor.current === watch.id) return;
    autoRanFor.current = watch.id;
    setRunWatchId(watch.id);
    run(watchEntries);
  }, [watch, watchEntries, tenantsLoading, inHomeTenant, run]);

  const rows = useMemo(() => result?.rows ?? [], [result]);
  const { table, globalFilter, setGlobalFilter, visibilityStorageKey } = useEntityTable({
    data: rows,
    columns: permissionCheckColumns,
    getRowId: (r) => r.key,
    storageName: "permission-check",
    initialSorting: [
      { id: "tier", desc: false },
      { id: "holder", desc: false },
    ],
    globalFilterFn: permissionCheckGlobalFilter,
  });
  const showResult = requests !== null && result !== null && !isRunning;
  // The watch line shows only while the result is the run of the watch in ?watch.
  const shownWatch = watch && runWatchId === watch.id ? watch : undefined;
  const watchedRights = countWatchedRights(watchEntries);
  const holders = countHolders(rows);
  const shownError = error ?? (watchId ? automationsError : null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Permission Check"
        count={showResult ? rows.length : undefined}
        filteredCount={showResult ? table.getFilteredRowModel().rows.length : undefined}
      />

      {/* ── A watch opened from its mail ─────────────────────────── */}
      {watchId && !automationsLoading && !automationsError && !watch && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          This watch no longer exists.
        </p>
      )}

      {/* ── What to check ─────────────────────────────────────────── */}
      <RightsSelector>
        {(selection) => (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={() => {
                if (!selection) return;
                setRunWatchId(null);
                run([selection]);
              }}
              disabled={isRunning || !selection}
            >
              <Play className={`mr-1.5 h-4 w-4 ${isRunning ? "animate-pulse" : ""}`} />
              {isRunning ? "Checking…" : "Run check"}
            </Button>
            {/* Turn the selection into a Permission Watch — the deploy page
                opens with it as the watch's first entry. */}
            <Button
              variant="outline"
              disabled={!selection || !inHomeTenant}
              onClick={() =>
                selection &&
                navigate(PERMISSION_WATCH_DEPLOY_PATH, { state: { watchRights: [selection] } })
              }
            >
              <Eye className="mr-1.5 h-4 w-4" />
              Watch this selection
            </Button>
            {!inHomeTenant && (
              <span className="text-xs text-muted-foreground">Watches run in the home tenant — switch to it to watch rights.</span>
            )}
            {isRunning && (
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {progress ?? "Starting…"}
              </span>
            )}
          </div>
        )}
      </RightsSelector>

      {shownError && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {shownError}
        </div>
      )}

      {/* ── Result ────────────────────────────────────────────────── */}
      {showResult && (
        <section className="space-y-4">
          {shownWatch && (
            <p className="text-sm">
              Holders of the watch <strong>{shownWatch.name}</strong> — {watchedRights}{" "}
              {watchedRights === 1 ? "right" : "rights"} · {holders} {holders === 1 ? "holder" : "holders"}
            </p>
          )}
          <div className="flex items-center justify-between gap-4">
            <DataTableSearch
              placeholder="Search holders, rights, paths…"
              value={globalFilter}
              onChange={setGlobalFilter}
            />
            <div className="flex items-center gap-2">
              <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
              <ExportCsvButton
                // Sorted AND filtered — getFilteredRowModel would drop the sort.
                rows={table.getPrePaginationRowModel().rows.map((r) => r.original)}
                columns={permissionCheckCsvColumns}
                filenamePrefix="permission-check"
              />
            </div>
          </div>
          <DataTableActiveFilters table={table} />
          <DataTable table={table} emptyMessage="No holder found for the selected rights." />

          {/* PIM: no licence is a FACT about the tenant (muted, the list is
              complete); an unreadable PIM is a GAP in this result (amber). */}
          {result.pimStatus === "unlicensed" && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                This tenant has no <strong>Entra ID P2 or Entra ID Governance</strong> license, so Privileged
                Identity Management is not available here. There are no eligible assignments and no PIM for Groups
                to miss — every row above is standing.
              </span>
            </p>
          )}
          {result.pimStatus === "unreadable" && (
            <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>Privileged Identity Management could not be read</strong> — eligible (just-in-time)
                assignments may be missing from this list. Check that your account holds a role allowed to read PIM,
                such as Global Reader (activate it first if it is PIM-eligible).
              </span>
            </p>
          )}
          {result.unreadable.length > 0 && (
            <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>
                  Members, owners or PIM for Groups eligibility of {result.unreadable.length}{" "}
                  {result.unreadable.length === 1 ? "object" : "objects"} could not be read
                </strong>{" "}
                — rows that run through them may be missing:{" "}
                {result.unreadable
                  .slice(0, UNREADABLE_SHOWN)
                  .map((o) => o.displayName)
                  .join(", ")}
                {result.unreadable.length > UNREADABLE_SHOWN &&
                  ` and ${result.unreadable.length - UNREADABLE_SHOWN} more`}
                .
              </span>
            </p>
          )}
          {requests.some((r) => r.category === "apiPermissions") && (
            <div className="space-y-1.5 text-xs text-muted-foreground">
              <p className="flex items-start gap-2">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Application Administrator, Cloud Application Administrator and Privileged Role Administrator can
                  take over any application in the tenant, and with it these permissions. They are not listed per
                  row — check who holds those roles under <strong>Entra roles</strong>.
                </span>
              </p>
              <p className="flex items-start gap-2">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Microsoft's own applications can reach an API through preauthorization, which leaves no grant to
                  read. A Microsoft app missing from this list is unknown, not without access.
                </span>
              </p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
