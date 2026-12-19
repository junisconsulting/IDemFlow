import { useMemo, useState, useCallback, type Dispatch, type SetStateAction } from "react";
import { Link } from "react-router-dom";
import type { Row } from "@tanstack/react-table";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
} from "@tanstack/react-table";
import type { SortingState, ColumnFiltersState } from "@tanstack/react-table";
import { Search, RefreshCw, UserCog } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { DataTable, ROW_STEP } from "@/components/data-table/DataTable";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { roleAssignmentColumns } from "@/components/eam/RoleAssignmentColumns";
import { ROLE_TASK, RoleAssignmentTaskList } from "@/components/tiering/RoleAssignmentTaskList";
import { TaskFilterChip } from "@/components/tiering/TaskList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDirectoryRoleAssignments } from "@/hooks/useDirectoryRoleAssignments";
import { ASSIGNED_TO_LABEL, assignedTo, scopeText, stateLabel } from "@/lib/tiering/roleAssignments";
import { defaultOrder, roleAssignmentTasks, type RoleTaskId } from "@/lib/tiering/roleAssignmentTasks";
import type { CsvColumn } from "@/lib/csv-export";
import { TIER_BORDER, tierText } from "@/lib/tiers";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

/** CSV columns for export */
const ASSIGNMENT_CSV_COLUMNS: CsvColumn<EnrichedRoleAssignment>[] = [
  { header: "Principal", accessor: (r) => r.principalDisplayName ?? r.principalId },
  { header: "Assigned to", accessor: (r) => ASSIGNED_TO_LABEL[assignedTo(r)] },
  { header: "Role", accessor: (r) => r.roleDisplayName ?? r.roleDefinitionId },
  { header: "Tier", accessor: (r) => tierText(r.tier) },
  { header: "Assignment", accessor: (r) => stateLabel(r.state) },
  { header: "Managed Group", accessor: (r) => r.isManagedGroup },
  { header: "Scope", accessor: (r) => scopeText(r).label },
  { header: "Scope ID", accessor: (r) => r.directoryScopeId },
];

/** The "Assigned to" filter: the principal kinds, apps by kind (decision 24). */
const ASSIGNED_TO_OPTIONS: [string, string][] = [
  ["all", "Assigned to: all"],
  ...(["user", "group", "myOrg", "thirdParty", "microsoft", "ownerUnknown", "managedIdentity"] as const).map(
    (k): [string, string] => [k, ASSIGNED_TO_LABEL[k]],
  ),
];

/**
 * Directory Role Assignments page (/tiering/assignments, spec role-assignments-tasks).
 * Shows ALL role assignments in the tenant — permanent, time-bound, activated and eligible —
 * below a task list that says, most critical first, what to fix, how and where (UX rule 8).
 * Read-only: every fix happens in the Microsoft Entra admin center.
 */
export function TieringRoleAssignmentsPage() {
  const { assignments, reads, pimUnlicensed, declaredBreakGlass, isLoading, error, refetch } = useDirectoryRoleAssignments();

  // No task list before every read has settled, and none after a failed role read (decision 16).
  const tasks = useMemo(
    () => (reads && !error ? roleAssignmentTasks({ assignments, reads, declaredBreakGlass }) : undefined),
    [assignments, reads, declaredBreakGlass, error],
  );

  // Table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [filter, setFilter] = useState<RoleTaskId | null>(null);

  // A task whose rows are gone after a refresh clears its filter for good (decision 25a).
  const taskIds = tasks?.tasks.find((t) => t.id === filter)?.rowIds;
  const filterIds = taskIds && taskIds.size > 0 ? taskIds : undefined;
  const activeFilter = filterIds ? filter : null;
  if (filter !== null && tasks && !filterIds) setFilter(null);

  // Default order: severity, tier, name (decision 22); a click on a column header sorts on top of it.
  const data = useMemo(() => {
    const rows = filterIds ? assignments.filter((a) => filterIds.has(a.id)) : assignments;
    return [...rows].sort(defaultOrder);
  }, [assignments, filterIds]);

  // "Show" clears the column filters, so the task's rows are visible, and keeps the search (decision 25a).
  const showTask = useCallback((id: RoleTaskId | null) => {
    setFilter(id);
    if (id) setColumnFilters([]);
  }, []);

  const columns = useMemo(() => roleAssignmentColumns(pimUnlicensed), [pimUnlicensed]);
  const table = useReactTable({
    data,
    columns,
    state: { sorting, columnFilters, globalFilter },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: ROW_STEP } },
    autoResetPageIndex: false,
    globalFilterFn: (row, _columnId, filterValue: string) => {
      const search = filterValue.toLowerCase();
      return (
        (row.original.principalDisplayName?.toLowerCase().includes(search) ??
          false) ||
        (row.original.roleDisplayName?.toLowerCase().includes(search) ?? false)
      );
    },
  });

  // Sorted AND filtered rows for the CSV export, in the table's order.
  const filteredRows = table.getPrePaginationRowModel().rows.map((r) => r.original);

  const getRowClassName = useCallback(
    (row: Row<EnrichedRoleAssignment>) => {
      const tier = row.original.tier;
      if (!tier) return undefined;
      return `border-l-4 ${TIER_BORDER[tier]}`;
    },
    []
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Directory Role Assignments"
        count={error || isLoading ? undefined : assignments.length}
        filteredCount={table.getFilteredRowModel().rows.length}
        actions={
          <div className="flex items-center gap-2">
            {/* The per-person view lives in the Users list (decision 27). */}
            <Button variant="outline" size="sm" asChild>
              <Link to="/users?type=admin">
                <UserCog className="mr-1.5 h-4 w-4" />
                Admin accounts
              </Link>
            </Button>
            <ExportCsvButton
              rows={filteredRows}
              columns={ASSIGNMENT_CSV_COLUMNS}
              filenamePrefix="role-assignments"
              disabled={isLoading || !!error}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={refetch}
              disabled={isLoading}
            >
              <RefreshCw
                className={`mr-1.5 h-4 w-4 ${isLoading ? "animate-spin" : ""}`}
              />
              {isLoading ? "Loading…" : "Refresh"}
            </Button>
          </div>
        }
      />

      {/* Error: neither tasks nor table, so nothing unread shows as "none" (decision 16). */}
      {error ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </div>
      ) : (
        <>
          <RoleAssignmentTaskList list={tasks} pimUnlicensed={pimUnlicensed} active={activeFilter} onShow={showTask} />

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search principal or role…"
                aria-label="Search principal or role"
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                className="w-64 pl-8"
              />
            </div>

            <ColumnFilterSelect
              columnId="assignedTo"
              columnFilters={columnFilters}
              setColumnFilters={setColumnFilters}
              className="w-48"
              options={ASSIGNED_TO_OPTIONS}
            />

            <ColumnFilterSelect
              columnId="state"
              columnFilters={columnFilters}
              setColumnFilters={setColumnFilters}
              className="w-44"
              options={[
                ["all", "All assignments"],
                ["permanent", "Permanent"],
                ["until", "Active until"],
                ["activated", "Activated via PIM"],
                ["eligible", "Eligible"],
                ["unknown", "Unknown"],
              ]}
            />

            <ColumnFilterSelect
              columnId="tier"
              columnFilters={columnFilters}
              setColumnFilters={setColumnFilters}
              className="w-36"
              options={[
                ["all", "All tiers"],
                ["t0", "T0"],
                ["t1", "T1"],
                ["t2", "T2"],
                ["unclassified", "Unclassified"],
                ["unknown", "Unknown"],
              ]}
            />

            {activeFilter && <TaskFilterChip title={ROLE_TASK[activeFilter].title} onClear={() => setFilter(null)} />}
          </div>

          {/* Table */}
          {isLoading ? (
            <div className="space-y-2">
              {[1, 2, 3, 4, 5].map((i) => (
                <div
                  key={i}
                  className="h-12 animate-pulse rounded-md border bg-muted"
                />
              ))}
            </div>
          ) : (
            <DataTable
              table={table}
              getRowClassName={getRowClassName}
              emptyMessage="No directory role assignments found."
            />
          )}
        </>
      )}
    </div>
  );
}

/** One equals-filter on a column as a dropdown; "all" clears it. */
function ColumnFilterSelect({
  columnId,
  columnFilters,
  setColumnFilters,
  options,
  className,
}: {
  columnId: string;
  columnFilters: ColumnFiltersState;
  setColumnFilters: Dispatch<SetStateAction<ColumnFiltersState>>;
  options: [value: string, label: string][];
  className: string;
}) {
  return (
    <Select
      value={(columnFilters.find((f) => f.id === columnId)?.value as string) ?? "all"}
      onValueChange={(v) =>
        setColumnFilters((prev) => {
          const others = prev.filter((f) => f.id !== columnId);
          return v === "all" ? others : [...others, { id: columnId, value: v }];
        })
      }
    >
      <SelectTrigger className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
