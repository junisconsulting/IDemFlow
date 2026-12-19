import { useMemo, useState, type ReactNode } from "react";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import { AlertTriangle, Info, Loader2, RefreshCw, Search } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { DomainDriftBanner } from "@/components/baselines/DomainDriftBanner";
import { DataTable, ROW_STEP } from "@/components/data-table/DataTable";
import { protectionBanner } from "@/components/tiering/protection/protectionBanner";
import { protectionColumns } from "@/components/tiering/protection/protectionColumns";
import { ProtectionTaskList, taskFilterTitle, type TaskFilter } from "@/components/tiering/protection/ProtectionTaskList";
import { TaskFilterChip } from "@/components/tiering/TaskList";
import { TakeoverPreconditionsSection } from "@/components/tiering/protection/TakeoverPreconditionsSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { useT0Protection } from "@/hooks/useT0Protection";
import { useAutomations } from "@/hooks/useAutomations";
import { hdpJobLink } from "@/lib/automations/hardDeletionJob";
import { protectionTasks } from "@/lib/tiering/protectionTasks";
import type { ProtectionRow } from "@/lib/tiering/t0Protection";

const NO_ROWS: ProtectionRow[] = [];

/**
 * T0 Protection (/tiering/protection, ADR 0008): the T0-relevant objects of the tenant and,
 * for each, whether a role-assignable group protects it and whether Hard Deletion Protection
 * is set. Above them a task list says, once per fix, what to do and for how many objects (spec
 * t0-protection-tasks); below them, as a section of its own, what turns a T1 role into a
 * takeover path in this tenant (ADR 0014). Read-only (decision 25): nothing here does it.
 */
export function TieringProtectionPage() {
  const { protection, isLoading, isFetching, refetch } = useT0Protection();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<TaskFilter | null>(null);
  // The Hard Deletion Protection job's line, home tenant only (the job protects nothing else);
  // a non-Operator's refused read leaves it out silently.
  const home = useActiveTenantKey() === "home";
  const automations = useAutomations(home);
  const hdpJob = home ? hdpJobLink(automations) : null;

  const rows = protection?.rows ?? NO_ROWS;
  const tasks = useMemo(() => protection && protectionTasks(protection), [protection]);
  // A filter whose task left the list, or has no rows left, after a refresh no longer applies.
  const taskIds = filter === "protected" ? tasks?.fullyProtected : tasks?.tasks.find((t) => t.id === filter)?.rowIds;
  const filterIds = taskIds && taskIds.size > 0 ? taskIds : undefined;
  const activeFilter = filterIds ? filter : null;
  // Cleared for good, so it cannot come back by itself after a later refresh (decision 33).
  if (filter !== null && tasks && !filterIds) setFilter(null);
  const data = useMemo(() => (filterIds ? rows.filter((r) => filterIds.has(r.id)) : rows), [rows, filterIds]);
  const table = useReactTable({
    data,
    columns: protectionColumns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    // Row ids, not indices: an expanded "Listed because" stays with its row when a filter changes the list.
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: ROW_STEP } },
    autoResetPageIndex: false,
    globalFilterFn: (row, _col, value: string) => {
      const q = value.toLowerCase();
      const r = row.original;
      return [r.displayName, r.subtitle, ...r.listedBecause].some((t) => t?.toLowerCase().includes(q));
    },
  });

  const unread = protection?.notes.filter((n) => !n.pending) ?? [];
  const reading = protection?.notes.filter((n) => n.pending) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="T0 Protection"
        count={protection ? rows.length : undefined}
        filteredCount={table.getFilteredRowModel().rows.length}
        actions={
          <Button variant="outline" size="sm" onClick={refetch} disabled={isFetching}>
            <RefreshCw className={`mr-1.5 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
            {isFetching ? "Loading…" : "Refresh"}
          </Button>
        }
      />

      {protection && (
        <DomainDriftBanner
          {...protectionBanner(protection)}
          description="Role-assignable groups keep T0 objects out of reach of lower roles; Hard Deletion Protection keeps them restorable for 7 days after a deletion."
          counts={{}}
        />
      )}

      <ProtectionTaskList list={tasks} active={activeFilter} onShow={setFilter} hdpJob={hdpJob} />

      {protection?.activeOnly && (
        <Notice icon={Info}>
          This tenant has no Microsoft Entra ID P2, so eligible role assignments do not exist: the admin accounts below
          come from active assignments only.
        </Notice>
      )}

      {unread.length > 0 && (
        <Notice icon={AlertTriangle} tone="warning">
          <p className="font-medium">Not everything could be read. What is missing shows as unknown, never as unprotected:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {unread.map((n) => (
              <li key={n.label}>
                <span className="font-medium">{n.label}:</span> {n.reason}
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {reading.map((n) => (
        <p key={n.label} className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {n.label}: {n.reason}
        </p>
      ))}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-64">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input
            placeholder="Search objects or reasons…"
            aria-label="Search objects or reasons"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
          />
        </div>
        {activeFilter && <TaskFilterChip title={taskFilterTitle(activeFilter)} onClear={() => setFilter(null)} />}
      </div>

      {isLoading ? (
        <div className="space-y-2" aria-label="Loading">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded-md border bg-muted" />
          ))}
        </div>
      ) : (
        <DataTable table={table} emptyMessage="No T0-relevant objects found among what could be read." />
      )}

      <TakeoverPreconditionsSection preconditions={protection?.preconditions} />
    </div>
  );
}

/** A note block above the table. */
function Notice({
  icon: Icon,
  tone = "info",
  children,
}: {
  icon: typeof Info;
  tone?: "info" | "warning";
  children: ReactNode;
}) {
  const colors =
    tone === "warning"
      ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300"
      : "border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-300";
  return (
    <div className={`flex items-start gap-3 rounded-md border p-4 text-sm ${colors}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
