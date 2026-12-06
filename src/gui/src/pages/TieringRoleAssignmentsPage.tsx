import { useState, useCallback, type Dispatch, type SetStateAction } from "react";
import type { Row } from "@tanstack/react-table";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
} from "@tanstack/react-table";
import type { SortingState, ColumnFiltersState } from "@tanstack/react-table";
import {
  ShieldAlert,
  Users,
  User,
  Bot,
  AlertTriangle,
  Search,
  RefreshCw,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { DataTable } from "@/components/data-table/DataTable";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { roleAssignmentColumns } from "@/components/eam/RoleAssignmentColumns";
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
import {
  ASSIGNED_TO_LABEL,
  globalAdminSubtitle,
  permanentT0T1Subtitle,
  standingT0T1Warning,
  stateLabel,
} from "@/lib/tiering/roleAssignments";
import type { CsvColumn } from "@/lib/csv-export";
import { TIER_BORDER, tierText } from "@/lib/tiers";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

/** CSV columns for export */
const ASSIGNMENT_CSV_COLUMNS: CsvColumn<EnrichedRoleAssignment>[] = [
  { header: "Principal", accessor: (r) => r.principalDisplayName ?? r.principalId },
  { header: "Assigned to", accessor: (r) => ASSIGNED_TO_LABEL[r.principalType] },
  { header: "Role", accessor: (r) => r.roleDisplayName ?? r.roleDefinitionId },
  { header: "Tier", accessor: (r) => tierText(r.tier) },
  { header: "Assignment", accessor: (r) => stateLabel(r.state) },
  { header: "Managed Group", accessor: (r) => r.isManagedGroup },
  { header: "Scope", accessor: (r) => r.directoryScopeId },
];

/**
 * Directory Role Assignments page (/tiering/assignments).
 * Shows ALL role assignments in the tenant — permanent, time-bound, activated
 * and eligible. Detects anti-patterns: T0/T1 roles users hold permanently
 * (declared break-glass accounts aside), too many Global Admins.
 */
export function TieringRoleAssignmentsPage() {
  const { assignments, summary, pim, breakGlassUnknown, isLoading, error, refetch } =
    useDirectoryRoleAssignments();
  const standingWarning = standingT0T1Warning(summary, { pimUnlicensed: pim.unlicensed, breakGlassUnknown });

  // Table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");

  const table = useReactTable({
    data: assignments,
    columns: roleAssignmentColumns,
    state: { sorting, columnFilters, globalFilter },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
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
        count={summary.totalAssignments}
        filteredCount={table.getFilteredRowModel().rows.length}
        actions={
          <div className="flex items-center gap-2">
            <ExportCsvButton
              rows={filteredRows}
              columns={ASSIGNMENT_CSV_COLUMNS}
              filenamePrefix="role-assignments"
              disabled={isLoading}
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

      {/* Error */}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Permanent T0/T1 (users)"
          // A lower bound while some states are Unknown: never a bare "0" for "not known".
          value={`${summary.permanentT0T1UserCount}${summary.possiblyPermanentT0T1UserCount > 0 ? "+" : ""}`}
          subtitle={permanentT0T1Subtitle(summary)}
          icon={User}
        />
        <KpiCard
          title="Via Group"
          value={summary.groupAssignments}
          subtitle="Assigned through security groups"
          icon={Users}
        />
        <KpiCard
          title="Global Admins"
          value={summary.globalAdmin.total}
          subtitle={globalAdminSubtitle(summary.globalAdmin)}
          icon={ShieldAlert}
        />
        <KpiCard
          title="Service Principals"
          value={summary.spAssignments}
          subtitle="Non-human role assignments"
          icon={Bot}
        />
      </div>

      {/* Governance warnings */}
      {standingWarning && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          <strong>Governance concern:</strong> {standingWarning}
        </div>
      )}

      {pim.eligibleUnreadable && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          Eligible assignments could not be read, so they are missing below: {pim.eligibleUnreadable}
        </div>
      )}

      {summary.globalAdmin.total > 5 && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          <ShieldAlert className="mr-1.5 inline h-4 w-4" />
          <strong>Security concern:</strong>{" "}
          {summary.globalAdmin.total} Global Administrator accounts (
          {globalAdminSubtitle(summary.globalAdmin)}). Microsoft recommends
          fewer than 5. Only 2 should be permanent (Break Glass accounts).
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search principal or role…"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            className="w-64 pl-8"
          />
        </div>

        <ColumnFilterSelect
          columnId="principalType"
          columnFilters={columnFilters}
          setColumnFilters={setColumnFilters}
          className="w-44"
          options={[
            ["all", "Assigned to: all"],
            ["user", "User"],
            ["group", "Group"],
            ["servicePrincipal", "Service principal"],
          ]}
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
          className="w-28"
          options={[
            ["all", "All tiers"],
            ["t0", "T0"],
            ["t1", "T1"],
            ["t2", "T2"],
          ]}
        />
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
