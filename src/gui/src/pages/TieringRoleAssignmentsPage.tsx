import { useState, useCallback } from "react";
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
import { directUserTierSubtitle } from "@/lib/tiering/roleAssignments";
import type { CsvColumn } from "@/lib/csv-export";
import { TIER_BORDER, tierText } from "@/lib/tiers";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

/** CSV columns for export */
const ASSIGNMENT_CSV_COLUMNS: CsvColumn<EnrichedRoleAssignment>[] = [
  { header: "Principal", accessor: (r) => r.principalDisplayName ?? r.principalId },
  { header: "Principal Type", accessor: (r) => r.principalType },
  { header: "Role", accessor: (r) => r.roleDisplayName ?? r.roleDefinitionId },
  { header: "Tier", accessor: (r) => tierText(r.tier) },
  { header: "Assignment Method", accessor: (r) => r.assignmentMethod },
  { header: "Managed Group", accessor: (r) => r.isManagedGroup },
  { header: "Scope", accessor: (r) => r.directoryScopeId },
];

/**
 * Directory Role Assignments page (/tiering/assignments).
 * Shows ALL role assignments in the tenant — not just PIM-managed ones.
 * Detects anti-patterns: direct user assignments to T0/T1 roles,
 * too many Global Admins, assignments outside the group model.
 */
export function TieringRoleAssignmentsPage() {
  const { assignments, summary, isLoading, error, refetch } =
    useDirectoryRoleAssignments();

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
          title="Direct User Assignments"
          value={summary.directUserAssignments}
          subtitle={directUserTierSubtitle(summary)}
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
          value={summary.globalAdminCount}
          subtitle={
            summary.globalAdminCount > 5
              ? "Microsoft recommends fewer than 5"
              : "Within recommended limit"
          }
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
      {summary.directUserT0T1Count > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          <strong>Governance concern:</strong>{" "}
          {summary.directUserT0T1Count} direct user assignment
          {summary.directUserT0T1Count > 1 ? "s" : ""} to T0/T1 roles
          detected. The tier best practices recommend assigning roles
          through direct PIM-eligible assignments for consistent governance
          and audit trails.
        </div>
      )}

      {summary.globalAdminCount > 5 && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          <ShieldAlert className="mr-1.5 inline h-4 w-4" />
          <strong>Security concern:</strong>{" "}
          {summary.globalAdminCount} Global Administrator assignments detected.
          Microsoft recommends fewer than 5. Only 2 should be permanent (Break
          Glass accounts).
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

        <Select
          value={
            (columnFilters.find((f) => f.id === "assignmentMethod")
              ?.value as string) ?? "all"
          }
          onValueChange={(v) =>
            setColumnFilters((prev) => {
              const filtered = prev.filter(
                (f) => f.id !== "assignmentMethod"
              );
              return v === "all"
                ? filtered
                : [...filtered, { id: "assignmentMethod", value: v }];
            })
          }
        >
          <SelectTrigger className="w-40">
            <SelectValue placeholder="All methods" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All methods</SelectItem>
            <SelectItem value="direct-user">Direct User</SelectItem>
            <SelectItem value="via-group">Via Group</SelectItem>
            <SelectItem value="service-principal">Service Principal</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={
            (columnFilters.find((f) => f.id === "tier")?.value as string) ??
            "all"
          }
          onValueChange={(v) =>
            setColumnFilters((prev) => {
              const filtered = prev.filter((f) => f.id !== "tier");
              return v === "all"
                ? filtered
                : [...filtered, { id: "tier", value: v }];
            })
          }
        >
          <SelectTrigger className="w-28">
            <SelectValue placeholder="All tiers" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All tiers</SelectItem>
            <SelectItem value="t0">T0</SelectItem>
            <SelectItem value="t1">T1</SelectItem>
            <SelectItem value="t2">T2</SelectItem>
          </SelectContent>
        </Select>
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
