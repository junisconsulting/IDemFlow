import { useEffect, useMemo, useCallback } from "react";
import { toast } from "sonner";
import { Laptop, Download, Ban, Play, Trash2 } from "lucide-react";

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
import {
  DataTable,
  DataTableSearch,
  DataTableActiveFilters,
  DataTableColumnVisibility,
  BulkActionsBar,
  SelectAllButton,
  WITHOUT_DELETED,
  deletedHiddenMessage,
} from "@/components/data-table";
import type { BulkAction } from "@/components/data-table";
import { useEntityTable } from "@/hooks/useEntityTable";
import {
  getDeviceColumns,
  renderExpandedDeviceRow,
  deviceGlobalFilterFn,
  getTrustTypeLabel,
} from "@/components/devices/columns";
import type { DeviceActionCallbacks } from "@/components/devices/columns";
import { formatDate } from "@/lib/dateUtils";
import { downloadCsv, toCsvString, buildCsvFilename } from "@/lib/csv-export";
import type { CsvColumn } from "@/lib/csv-export";
import type { Device } from "@/types/device";

const csvColumns: CsvColumn<Device>[] = [
  { header: "Display Name", accessor: (d) => d.displayName },
  { header: "Device ID", accessor: (d) => d.deviceId },
  { header: "Status", accessor: (d) => d.status },
  { header: "Operating System", accessor: (d) => d.operatingSystem ?? "Unknown" },
  { header: "Trust Type", accessor: (d) => getTrustTypeLabel(d.trustType) },
  { header: "Ownership", accessor: (d) => d.deviceOwnership ?? "" },
  { header: "Compliance", accessor: (d) => (d.isCompliant === true ? "Compliant" : d.isCompliant === false ? "Non-compliant" : "N/A") },
  { header: "Registered", accessor: (d) => formatDate(d.registrationDateTime) },
  { header: "Last Seen", accessor: (d) => formatDate(d.approximateLastSignInDateTime) },
  { header: "Owners", accessor: (d) => d.registeredOwners.map((o) => o.displayName).join("; ") },
  { header: "Deleted", accessor: (d) => (d.deletedDateTime ? formatDate(d.deletedDateTime) : "") },
];

interface DeviceTableProps {
  devices: Device[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onFilteredCountChange?: (count: number) => void;
  actions?: DeviceActionCallbacks;
  pendingDeviceIds?: ReadonlySet<string>;
}

export function DeviceTable({
  devices,
  isLoading,
  error,
  onRetry,
  onFilteredCountChange,
  actions,
  pendingDeviceIds,
}: DeviceTableProps) {
  const columns = useMemo(
    () => getDeviceColumns(actions, pendingDeviceIds),
    [actions, pendingDeviceIds]
  );

  const getRowClassName = useCallback(
    (row: { original: Device }) =>
      pendingDeviceIds?.has(row.original.id) ? "opacity-60 transition-opacity" : undefined,
    [pendingDeviceIds]
  );

  const { table, globalFilter, setGlobalFilter, setRowSelection } = useEntityTable({
    data: devices,
    columns,
    // Stable row id (the device object id) so the current selection stays
    // bound to the same devices across a refetch/reorder. Without this,
    // TanStack keys selection by array index and a background refresh can
    // silently retarget bulk Disable/Enable/Delete to different devices.
    getRowId: (row) => row.id,
    storageName: "devices",
    visibilityDefaults: { registrationDateTime: false },
    initialSorting: [{ id: "displayName", desc: false }],
    initialColumnFilters: [{ id: "status", value: WITHOUT_DELETED }],
    globalFilterFn: deviceGlobalFilterFn,
    selectable: true,
    expandable: true,
  });

  // Filtered selected model: bulk Disable/Enable/Delete must only touch
  // devices visible under the current filter. With the stable getRowId above,
  // selection now persists across filter changes, so the unfiltered model
  // would act on devices selected under a previous filter and now hidden.
  const selectedRows = table.getFilteredSelectedRowModel().rows;
  const filteredCount = table.getFilteredRowModel().rows.length;

  useEffect(() => {
    onFilteredCountChange?.(filteredCount);
  }, [filteredCount, onFilteredCountChange]);

  const handleExportCsv = useCallback(() => {
    // Sorted AND filtered, so the file matches the table's order.
    const visibleRows = table.getPrePaginationRowModel().rows;
    const data = visibleRows.map((row) => row.original);
    downloadCsv(toCsvString(csvColumns, data), buildCsvFilename("devices"));
    toast.success(`Exported ${data.length} device(s)`);
  }, [table]);

  const handleBulkDisable = useCallback(async () => {
    const enabledRows = selectedRows.filter((r) => r.original.status === "enabled");
    if (enabledRows.length === 0) {
      toast.info("No enabled devices selected");
      return;
    }
    // One device after another; the page's handler toasts each result itself.
    for (const row of enabledRows) {
      await actions?.onDisable(row.original);
    }
    setRowSelection({});
  }, [selectedRows, actions]);

  const handleBulkEnable = useCallback(async () => {
    const disabledRows = selectedRows.filter((r) => r.original.status === "disabled");
    if (disabledRows.length === 0) {
      toast.info("No disabled devices selected");
      return;
    }
    // One device after another; the page's handler toasts each result itself.
    for (const row of disabledRows) {
      await actions?.onEnable(row.original);
    }
    setRowSelection({});
  }, [selectedRows, actions]);

  const handleBulkDelete = useCallback(() => {
    const notDeletedRows = selectedRows.filter((r) => r.original.status !== "deleted");
    if (notDeletedRows.length === 0) {
      toast.info("No devices to delete");
      return;
    }
    if (
      !confirm(
        `Delete ${notDeletedRows.length} device(s)? They are moved to the recycle bin and can be restored for 30 days before they are purged permanently.` +
          (notDeletedRows.some((r) => !r.original.trustType)
            ? " Devices without a trust type are deleted permanently."
            : "")
      )
    ) {
      return;
    }
    for (const row of notDeletedRows) {
      actions?.onDelete(row.original, { alreadyConfirmed: true });
    }
    toast.info(`Marked ${notDeletedRows.length} device(s) for deletion`);
    setRowSelection({});
  }, [selectedRows, actions]);

  const bulkActions: BulkAction[] = selectedRows.length > 0 ? [
    {
      id: "disable",
      label: "Disable",
      icon: Ban,
      onClick: handleBulkDisable,
      variant: "outline",
    },
    {
      id: "enable",
      label: "Enable",
      icon: Play,
      onClick: handleBulkEnable,
      variant: "outline",
    },
    {
      id: "delete",
      label: "Delete",
      icon: Trash2,
      onClick: handleBulkDelete,
      variant: "destructive",
    },
  ] : [];

  // ── Rendering ────────────────────────────────────────────────────────

  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 space-y-4">
        <p className="text-red-900 font-semibold">Failed to load devices</p>
        <p className="text-red-800 text-sm">{error}</p>
        <Button onClick={onRetry} variant="outline" size="sm">
          Retry
        </Button>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              {Array.from({ length: 10 }).map((_, i) => (
                <TableHead key={i}>
                  <Skeleton className="h-4 w-24" />
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 8 }).map((_, row) => (
              <TableRow key={row}>
                {Array.from({ length: 10 }).map((_, col) => (
                  <TableCell key={col}>
                    <Skeleton className="h-4 w-32" />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  }

  if (devices.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-12 text-center">
        <Laptop className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
        <p className="text-lg font-semibold text-muted-foreground">No devices found</p>
        <p className="text-sm text-muted-foreground">
          Devices registered in your Entra ID tenant will appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <DataTableSearch
          placeholder="Search devices..."
          value={globalFilter}
          onChange={setGlobalFilter}
        />
        <div className="flex items-center gap-2">
          <SelectAllButton table={table} />
          <DataTableColumnVisibility table={table} />
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            className="gap-2"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
        </div>
      </div>

      <DataTableActiveFilters table={table} />

      {selectedRows.length > 0 && (
        <BulkActionsBar
          selectedCount={selectedRows.length}
          totalCount={table.getFilteredRowModel().rows.length}
          actions={bulkActions}
          onClearSelection={() => setRowSelection({})}
        />
      )}

      <DataTable
        table={table}
        getRowClassName={getRowClassName}
        renderExpandedRow={renderExpandedDeviceRow}
        emptyMessage={deletedHiddenMessage(table.getColumn("status")?.getFilterValue())}
      />
    </div>
  );
}
