/**
 * App Registration table powered by TanStack Table and the shared DataTable infrastructure.
 *
 * This is the most complex table in the application because it supports:
 *   - Row expansion (click to see credential details, permissions, metadata)
 *   - Per-column filters (text, enum, date-range, count-range)
 *   - Global search across display name, appId, notes, owners, permissions
 *   - Loading skeleton, error state, and empty state
 *   - Filtered count reporting back to the parent page header
 *
 * The column definitions and expanded row renderer live in ./columns.tsx.
 * This component owns the TanStack Table instance and wires up state.
 */

import { useMemo, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  AppWindow,
  RefreshCw,
  Download,
} from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DataTable, DataTableSearch, DataTableActiveFilters, DataTableColumnVisibility, BulkActionsBar, SelectAllButton, WITHOUT_DELETED, deletedHiddenMessage } from "@/components/data-table";
import type { BulkAction } from "@/components/data-table";
import { useEntityTable } from "@/hooks/useEntityTable";
import {
  getAppRegistrationColumns,
  renderExpandedAppRow,
  appRegistrationGlobalFilterFn,
} from "@/components/apps/columns";
import type { AppActionCallbacks } from "@/components/apps/columns";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { formatDate } from "@/lib/dateUtils";
import { appRegistrationUrlFilters, withDefaultFilters } from "@/lib/listUrlFilters";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";
import type { CsvColumn } from "@/lib/csv-export";
import { formatPermissionNames } from "@/types/appRegistration";
import type { AppRegistration, ActivitySourceDiagnostic } from "@/types/appRegistration";

/** CSV column definitions for app registration export */
const csvColumns: CsvColumn<AppRegistration>[] = [
  { header: "Display Name", accessor: (a) => a.displayName },
  { header: "Client ID", accessor: (a) => a.appId },
  { header: "Status", accessor: (a) => a.registrationStatus },
  { header: "Deleted On", accessor: (a) => (a.deletedDateTime ? formatDate(a.deletedDateTime) : "") },
  { header: "Sign-In Audience", accessor: (a) => a.signInAudience },
  { header: "Created", accessor: (a) => formatDate(a.createdDateTime) },
  { header: "Owners", accessor: (a) => a.owners.map((o) => o.displayName).join("; ") },
  { header: "Owner Count", accessor: (a) => a.owners.length },
  { header: "Credentials", accessor: (a) => a.credentials.length },
  { header: "Expired Credentials", accessor: (a) => a.credentials.filter((c) => c.status === "expired").length },
  { header: "Delegated Permissions", accessor: (a) => formatPermissionNames(a.permissions, "Delegated") },
  { header: "Application Permissions", accessor: (a) => formatPermissionNames(a.permissions, "Application") },
  { header: "Permission Count", accessor: (a) => a.permissions.length },
  // Blank / "No SP" are findings; a not-yet-loaded value must not look like one.
  {
    header: "Last Activity",
    accessor: (a) =>
      a.lastActivity === undefined ? "(unknown)" : formatDate(a.lastActivity?.lastActivityDateTime),
  },
  {
    header: "Service Principal",
    accessor: (a) =>
      a.accountEnabled === undefined
        ? "(unknown)"
        : a.accountEnabled === null
          ? "No SP"
          : a.accountEnabled
            ? "Enabled"
            : "Disabled",
  },
  { header: "Notes", accessor: (a) => a.notes },
  { header: "Service Management Reference", accessor: (a) => a.serviceManagementReference },
];

interface AppRegistrationTableProps {
  apps: AppRegistration[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  /**
   * Patches the cached owners of a single app in place. Called by the owner
   * popover after a successful add/remove so we avoid a full table refetch.
   */
  onOwnersUpdated: (appObjectId: string, newOwners: AppRegistration["owners"]) => void;
  /** Patches the cached service management reference of one app after the cell popover wrote it */
  onServiceManagementReferenceUpdated: (appObjectId: string, value: string | null) => void;
  onFilteredCountChange?: (count: number) => void;
  activityDiagnostics?: ActivitySourceDiagnostic[];
  /** Row-level action callbacks (disable, enable, delete) */
  actions?: AppActionCallbacks;
  /**
   * App object IDs whose lifecycle action is currently in flight. Rows in
   * this set are visually dimmed and have their actions dropdown disabled
   * to prevent double-firing while Graph's beta endpoint catches up.
   */
  pendingAppIds?: ReadonlySet<string>;
}

/** Main data table for App Registrations (application objects) */
export function AppRegistrationTable({
  apps,
  isLoading,
  error,
  onRetry,
  onOwnersUpdated,
  onServiceManagementReferenceUpdated,
  onFilteredCountChange,
  activityDiagnostics = [],
  actions,
  pendingAppIds,
}: AppRegistrationTableProps) {
  // ── Column definitions (memoised to avoid re-creation on every render) ──
  // onOwnersUpdated is a lightweight in-place cache patch. Using it here
  // (instead of onRetry) avoids refetching the full /applications list —
  // plus all owners, permission lookups and sign-in activity sources —
  // every time an owner is added or removed in the popover.
  const columns = useMemo(
    () =>
      getAppRegistrationColumns(
        activityDiagnostics,
        onOwnersUpdated,
        onServiceManagementReferenceUpdated,
        actions,
        pendingAppIds
      ),
    [activityDiagnostics, onOwnersUpdated, onServiceManagementReferenceUpdated, actions, pendingAppIds]
  );

  // Dim rows whose action is currently in flight so admins get immediate
  // visual feedback on click — the beta applications endpoint can take up
  // to 10s to report the new isDisabled state, so the optimistic update in
  // useAppRegistrations is bridged with this transient visual state.
  const getRowClassName = useCallback(
    (row: { original: AppRegistration }) =>
      pendingAppIds?.has(row.original.id)
        ? "opacity-60 transition-opacity"
        : undefined,
    [pendingAppIds]
  );

  // ── TanStack Table instance ──────────────────────────────────────────
  const [searchParams] = useSearchParams();
  const { table, globalFilter, setGlobalFilter, setRowSelection, visibilityStorageKey } =
    useEntityTable({
      data: apps,
      columns,
      getRowId: (row) => row.id,
      storageName: "app-registrations",
      visibilityDefaults: { signInAudience: false, serviceManagementReference: false },
      initialSorting: [{ id: "displayName", desc: false }],
      // Read once: useEntityTable takes its initial filters only on mount
      initialColumnFilters: withDefaultFilters(
        [{ id: "registrationStatus", value: WITHOUT_DELETED }],
        appRegistrationUrlFilters(searchParams)
      ),
      globalFilterFn: appRegistrationGlobalFilterFn,
      selectable: true,
      expandable: true,
    });

  // ── Bulk actions ──────────────────────────────────────────────────
  // Filtered model: selection survives a filter change, so rows a filter now hides are not acted on.
  const selectedRows = table.getFilteredSelectedRowModel().rows;
  const clearSelection = useCallback(() => setRowSelection({}), []);

  /** Export only the currently selected rows to CSV, in the table's sort order */
  const handleBulkExport = useCallback(() => {
    const rows = table
      .getPrePaginationRowModel()
      .rows.filter((r) => r.getIsSelected())
      .map((r) => r.original);
    const csv = toCsvString(csvColumns, rows);
    downloadCsv(csv, buildCsvFilename("app-registrations-selected"));
    toast.success(`Exported ${rows.length} rows to CSV`);
  }, [table]);

  const bulkActions: BulkAction[] = [
    {
      id: "export",
      label: "Export CSV",
      icon: Download,
      onClick: handleBulkExport,
    },
  ];

  // ── Report filtered count back to the parent page header ─────────────
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  useEffect(() => {
    onFilteredCountChange?.(filteredRowCount);
  }, [filteredRowCount, onFilteredCountChange]);

  /** Stable callback for the global search (avoids re-renders from DataTableSearch) */
  const handleSearchChange = useCallback((value: string) => {
    setGlobalFilter(value);
  }, []);

  // ── Loading skeleton ─────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-full max-w-sm" />
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[30px]" />
                <TableHead>Display Name</TableHead>
                <TableHead>Audience</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Owners</TableHead>
                <TableHead>Credentials</TableHead>
                <TableHead>Last Usage</TableHead>
                <TableHead>Permissions</TableHead>
                <TableHead>Tier</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  {Array.from({ length: 9 }).map((_, j) => (
                    <TableCell key={j}>
                      <Skeleton className="h-4 w-20" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    );
  }

  // ── Error state ──────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <AlertCircle className="mb-4 h-12 w-12 text-destructive" />
        <h3 className="mb-2 text-lg font-semibold">
          Failed to load app registrations
        </h3>
        <p className="mb-4 max-w-md text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" onClick={onRetry}>
          <RefreshCw className="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>
    );
  }

  // ── Empty state (no data in tenant) ──────────────────────────────────
  if (apps.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <AppWindow className="mb-4 h-12 w-12 text-muted-foreground" />
        <h3 className="mb-2 text-lg font-semibold">
          No app registrations found
        </h3>
        <p className="text-sm text-muted-foreground">
          There are no application objects in the tenant.
        </p>
      </div>
    );
  }

  // ── Main table render ────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {/* Global search + column visibility toggle */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <DataTableSearch
          value={globalFilter}
          onChange={handleSearchChange}
          placeholder="Search name, AppId, permissions, owner..."
        />
        <div className="flex items-center gap-2 sm:ml-auto">
          <SelectAllButton table={table} />
          <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
          <ExportCsvButton
            // Sorted AND filtered, so the file matches the table's order.
            rows={table.getPrePaginationRowModel().rows.map((r) => r.original)}
            columns={csvColumns}
            filenamePrefix="app-registrations"
            disabled={isLoading}
          />
        </div>
      </div>

      <DataTableActiveFilters table={table} />

      <BulkActionsBar
        selectedCount={selectedRows.length}
        totalCount={filteredRowCount}
        actions={bulkActions}
        onClearSelection={clearSelection}
      />

      {/* Table with row expansion and click-to-expand */}
      <DataTable
        table={table}
        renderExpandedRow={renderExpandedAppRow}
        emptyMessage={deletedHiddenMessage(table.getColumn("registrationStatus")?.getFilterValue())}
        getRowClassName={getRowClassName}
      />
    </div>
  );
}
