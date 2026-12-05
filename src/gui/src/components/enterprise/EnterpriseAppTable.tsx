/**
 * Enterprise Applications table using the shared DataTable infrastructure.
 *
 * Renders all enterprise apps (service principals) with per-column filtering,
 * sorting, global search, and expandable rows for permission details. Built on
 * TanStack Table with column definitions from ./columns.tsx and shared filter
 * components from @/components/data-table. The application type selector
 * and each selected type's load state render above the table.
 */

import { useEffect, useMemo, useCallback } from "react";
import type { Row } from "@tanstack/react-table";
import { AlertCircle, AppWindow, RefreshCw, Download } from "lucide-react";
import { toast } from "sonner";
import { useSearchParams } from "react-router-dom";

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
import { PermissionBadge } from "@/components/apps/PermissionBadge";
import {
  DataTable,
  DataTableSearch,
  DataTableActiveFilters,
  DataTableColumnVisibility,
  BulkActionsBar,
  SelectAllButton,
} from "@/components/data-table";
import type { BulkAction } from "@/components/data-table";
import { useEntityTable } from "@/hooks/useEntityTable";
import {
  getEnterpriseAppColumns,
  enterpriseAppGlobalFilterFn,
} from "@/components/enterprise/columns";
import type { EnterpriseAppActionCallbacks } from "@/components/enterprise/columns";
import { appTierRank, formatPermissionNames } from "@/types/appRegistration";
import type { ActivitySourceDiagnostic } from "@/types/appRegistration";
import type { EnterpriseApp } from "@/types/enterpriseApp";
import { appTypeLabel, type AppType } from "@/lib/apps/appType";
import type { AppTypeState } from "@/hooks/useEnterpriseApps";
import { AppTypeSelector } from "@/components/enterprise/AppTypeSelector";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { formatDate, formatDateTime } from "@/lib/dateUtils";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";
import type { CsvColumn } from "@/lib/csv-export";
import { isHiddenFromUsers } from "@/lib/apps/enterpriseAppActions";
import { enterpriseAppUrlFilters } from "@/lib/listUrlFilters";

/** CSV column definitions for enterprise app export */
const csvColumns: CsvColumn<EnterpriseApp>[] = [
  { header: "Display Name", accessor: (a) => a.displayName },
  { header: "App ID", accessor: (a) => a.appId },
  // Without this an exported row for a managed identity looks like an
  // enterprise application with no owners, no publisher and no credentials.
  { header: "Type", accessor: (a) => appTypeLabel(a.appType) },
  { header: "Publisher", accessor: (a) => a.publisherName },
  { header: "Enabled", accessor: (a) => a.accountEnabled ? "Yes" : "No" },
  { header: "Assignment Required", accessor: (a) => a.assignmentRequired ? "Yes" : "No" },
  { header: "Visible to Users", accessor: (a) => a.appType === "managedIdentity" ? "n/a" : isHiddenFromUsers(a.tags) ? "No" : "Yes" },
  { header: "Created", accessor: (a) => formatDate(a.createdDateTime) },
  { header: "Owners", accessor: (a) => a.owners.map((o) => o.displayName).join("; ") },
  { header: "Owner Count", accessor: (a) => a.owners.length },
  { header: "Credential Expiry", accessor: (a) => formatDate(a.earliestCredentialExpiry) },
  { header: "Has Expired Credentials", accessor: (a) => a.hasExpiredCredentials ? "Yes" : "No" },
  { header: "Delegated Permissions", accessor: (a) => formatPermissionNames(a.permissions, "Delegated") },
  { header: "Application Permissions", accessor: (a) => formatPermissionNames(a.permissions, "Application") },
  { header: "Permission Count", accessor: (a) => a.permissions.length },
  // Blank means "no activity found"; a not-yet-loaded value must not look the same.
  {
    header: "Last Activity",
    accessor: (a) =>
      a.lastActivity === undefined ? "(unknown)" : formatDate(a.lastActivity?.lastActivityDateTime),
  },
  { header: "Notes", accessor: (a) => a.notes },
];

interface EnterpriseAppTableProps {
  apps: EnterpriseApp[];
  /** No selected type has rows yet and one is still loading. */
  isLoading: boolean;
  /** Load state of each selected type (all four for an empty selection). */
  typeStates: AppTypeState[];
  /** The application type selector — rendered in every state of the table. */
  selection: readonly AppType[];
  onSelectionChange: (selection: AppType[]) => void;
  /**
   * Patches the cached owners of a single enterprise app in place. Called
   * by the owner popover after a successful add/remove so we avoid a full
   * table refetch.
   */
  onOwnersUpdated: (spObjectId: string, newOwners: EnterpriseApp["owners"]) => void;
  onFilteredCountChange?: (count: number) => void;
  activityDiagnostics?: ActivitySourceDiagnostic[];
  /** Row-level actions. Omitted, the actions column is not rendered at all. */
  actions?: EnterpriseAppActionCallbacks;
  /** Rows with an action in flight — their menu button shows a spinner. */
  pendingAppIds?: ReadonlySet<string>;
}

/** Render the expanded row detail panel showing permissions breakdown and metadata */
function renderExpandedRow(row: Row<EnterpriseApp>) {
  const app = row.original;

  return (
    <div className="bg-muted/30 py-4 px-6">
      <div className="space-y-3">
        {/* Application permissions section */}
        {app.permissions.some((p) => p.type === "Application") && (
          <div>
            <h4 className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
              Application Permissions
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {app.permissions
                .filter((p) => p.type === "Application")
                .sort((a, b) => appTierRank(a.tier) - appTierRank(b.tier))
                .map((p) => (
                  <PermissionBadge
                    key={`${p.type}-${p.name}`}
                    permission={p}
                  />
                ))}
            </div>
          </div>
        )}

        {/* Delegated permissions section */}
        {app.permissions.some((p) => p.type === "Delegated") && (
          <div>
            <h4 className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
              Delegated Permissions (Admin-Consented)
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {app.permissions
                .filter((p) => p.type === "Delegated")
                .map((p) => (
                  <PermissionBadge
                    key={`${p.type}-${p.name}`}
                    permission={p}
                  />
                ))}
            </div>
          </div>
        )}

        {app.permissions.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No permissions assigned.
          </p>
        )}

        {/* Metadata footer: audience, tags, notes */}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground pt-2 border-t">
          {app.signInAudience && (
            <span>
              Audience:{" "}
              <span className="font-medium text-foreground">
                {app.signInAudience}
              </span>
            </span>
          )}
          {app.tags.length > 0 && (
            <span>
              Tags:{" "}
              <span className="font-medium text-foreground">
                {app.tags.join(", ")}
              </span>
            </span>
          )}
          {app.notes && (
            <span>
              Notes:{" "}
              <span className="font-medium text-foreground">{app.notes}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** Main data table for Enterprise Applications (service principals) */
export function EnterpriseAppTable({
  apps,
  isLoading,
  typeStates,
  selection,
  onSelectionChange,
  onOwnersUpdated,
  onFilteredCountChange,
  activityDiagnostics = [],
  actions,
  pendingAppIds,
}: EnterpriseAppTableProps) {
  /**
   * Memoize columns so they only rebuild when diagnostics change.
   * onOwnersUpdated is a lightweight in-place cache patch — avoids
   * refetching the full enterprise apps list on every owner edit.
   */
  const columns = useMemo(
    () => getEnterpriseAppColumns(activityDiagnostics, onOwnersUpdated, actions, pendingAppIds),
    [activityDiagnostics, onOwnersUpdated, actions, pendingAppIds]
  );

  /** Stable reference for the global filter function */
  const globalFilterFn = useCallback(
    (
      row: Row<EnterpriseApp>,
      columnId: string,
      filterValue: string
    ) => enterpriseAppGlobalFilterFn(row, columnId, filterValue),
    []
  );

  const [searchParams] = useSearchParams();
  const { table, globalFilter, setGlobalFilter, setRowSelection, visibilityStorageKey } =
    useEntityTable({
      data: apps,
      columns,
      getRowId: (row) => row.id,
      storageName: "enterprise-apps",
      // Read once: useEntityTable takes its initial filters only on mount
      initialColumnFilters: enterpriseAppUrlFilters(searchParams),
      globalFilterFn,
      selectable: true,
      expandable: true,
    });

  /** Report filtered row count to parent for the page header badge */
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  useEffect(() => {
    onFilteredCountChange?.(filteredRowCount);
  }, [filteredRowCount, onFilteredCountChange]);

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
    downloadCsv(csv, buildCsvFilename("enterprise-apps-selected"));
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

  const loaded = typeStates.every((t) => t.hasData && !t.isFetching);

  // ── Toolbar, per-type status, then table / skeleton / empty state ──
  // The selector stays reachable in every state: a type that is empty,
  // failed or loading must never hide the way to pick another.
  return (
    <div className="space-y-4">
      {/* Type selector, global search + column visibility toggle */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <AppTypeSelector selection={selection} onChange={onSelectionChange} />
        <DataTableSearch
          value={globalFilter}
          onChange={setGlobalFilter}
          placeholder="Search name, AppId, permissions, owner..."
        />
        <div className="flex items-center gap-2 sm:ml-auto">
          <SelectAllButton table={table} />
          <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
          <ExportCsvButton
            // Sorted AND filtered, so the file matches the table's order.
            rows={table.getPrePaginationRowModel().rows.map((r) => r.original)}
            columns={csvColumns}
            filenamePrefix="enterprise-apps"
            disabled={isLoading}
          />
        </div>
      </div>

      {/* One line per selected type that is loading or failed */}
      {typeStates.map((t) => {
        const label = appTypeLabel(t.type);
        if (t.error) {
          return (
            <div
              key={t.type}
              className="flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <div className="flex-1">
                <p className="font-medium">
                  {t.hasData
                    ? `${label}: reload failed — showing data from ${formatDateTime(new Date(t.dataUpdatedAt).toISOString())}.`
                    : `${label}: could not be loaded.`}
                </p>
                <p className="text-muted-foreground">{t.error}</p>
              </div>
              <Button variant="outline" size="sm" onClick={t.retry} disabled={t.isFetching}>
                <RefreshCw className={`mr-2 h-4 w-4 ${t.isFetching ? "animate-spin" : ""}`} />
                Retry
              </Button>
            </div>
          );
        }
        if (t.isFetching && !isLoading) {
          return (
            <p key={t.type} className="text-xs text-muted-foreground">
              <RefreshCw className="mr-1 inline h-3 w-3 animate-spin" />
              Loading {label}…
            </p>
          );
        }
        return null;
      })}

      {/* Active filter chips showing which columns are currently filtered */}
      <DataTableActiveFilters table={table} />

      <BulkActionsBar
        selectedCount={selectedRows.length}
        totalCount={filteredRowCount}
        actions={bulkActions}
        onClearSelection={clearSelection}
      />

      {isLoading ? (
        // Loading skeleton — only while no selected type has rows yet
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[30px]" />
                <TableHead>Display Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Publisher</TableHead>
                <TableHead>Status</TableHead>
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
                  {Array.from({ length: 10 }).map((_, j) => (
                    <TableCell key={j}>
                      <Skeleton className="h-4 w-20" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : apps.length > 0 ? (
        // Table with per-column sort/filter and expandable rows
        <DataTable
          table={table}
          renderExpandedRow={renderExpandedRow}
          emptyMessage="No results matching your filters."
        />
      ) : loaded ? (
        // Empty state — every selected type loaded, none has rows
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <AppWindow className="mb-4 h-12 w-12 text-muted-foreground" />
          <h3 className="mb-2 text-lg font-semibold">No applications of the selected types</h3>
          <p className="text-sm text-muted-foreground">
            Application type: {typeStates.map((t) => appTypeLabel(t.type)).join(", ")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
