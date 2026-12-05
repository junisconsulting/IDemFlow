import { useMemo, useEffect } from "react";
import { AlertCircle, ArrowLeftRight, RefreshCw } from "lucide-react";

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
} from "@/components/data-table";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { useEntityTable } from "@/hooks/useEntityTable";
import {
  getScimConnectionColumns,
  renderExpandedScimRow,
  scimConnectionGlobalFilterFn,
  formatEntryCounts,
} from "@/components/scim/columns";
import {
  CONNECTOR_LABEL,
  HEALTH_LABEL,
  describeQuarantineReason,
} from "@/lib/scim/scimConnection";
import { formatDateTime } from "@/lib/dateUtils";
import type { CsvColumn } from "@/lib/csv-export";
import type { ScimConnection } from "@/types/scimConnection";

const csvColumns: CsvColumn<ScimConnection>[] = [
  { header: "Application", accessor: (c) => c.displayName },
  { header: "App ID", accessor: (c) => c.appId },
  { header: "Health", accessor: (c) => HEALTH_LABEL[c.health] },
  { header: "Type", accessor: (c) => CONNECTOR_LABEL[c.connectorKind] },
  { header: "Connector", accessor: (c) => c.templateId },
  { header: "Job Status", accessor: (c) => c.statusCode },
  { header: "Schedule State", accessor: (c) => c.scheduleState },
  {
    header: "Assigned",
    accessor: (c) => (c.assignedPrincipals === null ? "Unknown" : String(c.assignedPrincipals)),
  },
  { header: "Provisioned", accessor: (c) => formatEntryCounts(c.synchronizedEntryCounts) },
  { header: "Last Success", accessor: (c) => formatDateTime(c.lastSuccessAt) },
  { header: "Last Run", accessor: (c) => formatDateTime(c.lastExecutionAt) },
  { header: "Failures", accessor: (c) => String(c.successiveFailures) },
  { header: "App Enabled", accessor: (c) => (c.appEnabled ? "Enabled" : "Disabled") },
  {
    header: "Quarantine Reason",
    accessor: (c) => describeQuarantineReason(c.quarantineReason) ?? "",
  },
  { header: "Job ID", accessor: (c) => c.jobId },
];

interface ScimConnectionTableProps {
  connections: ScimConnection[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onFilteredCountChange?: (count: number) => void;
}

export function ScimConnectionTable({
  connections,
  isLoading,
  error,
  onRetry,
  onFilteredCountChange,
}: ScimConnectionTableProps) {
  const columns = useMemo(() => getScimConnectionColumns(), []);

  const { table, globalFilter, setGlobalFilter, visibilityStorageKey } =
    useEntityTable({
      data: connections,
      columns,
      // A service principal can carry several jobs, so the row identity is the
      // (app, job) pair — keying by app alone would collide.
      getRowId: (row) => `${row.spId}:${row.jobId}`,
      storageName: "scim",
      visibilityDefaults: {
        statusCode: false,
        lastExecutionAt: false,
        successiveFailures: false,
      },
      // Broken connections first: the page exists to surface them, so the
      // default sort must not bury a quarantined app under an alphabet of
      // healthy ones.
      initialSorting: [{ id: "health", desc: false }],
      globalFilterFn: scimConnectionGlobalFilterFn,
      expandable: true,
    });

  const filteredRows = table.getFilteredRowModel().rows;
  const filteredCount = filteredRows.length;

  useEffect(() => {
    onFilteredCountChange?.(filteredCount);
  }, [filteredCount, onFilteredCountChange]);

  // ── Rendering ────────────────────────────────────────────────────────

  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 space-y-4">
        <p className="text-red-900 font-semibold flex items-center gap-2">
          <AlertCircle className="h-4 w-4" />
          Failed to load SCIM connections
        </p>
        <p className="text-red-800 text-sm">{error}</p>
        <Button onClick={onRetry} variant="outline" size="sm">
          <RefreshCw className="mr-2 h-4 w-4" />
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
              {Array.from({ length: 9 }).map((_, i) => (
                <TableHead key={i}>
                  <Skeleton className="h-4 w-24" />
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 6 }).map((_, row) => (
              <TableRow key={row}>
                {Array.from({ length: 9 }).map((_, col) => (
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

  if (connections.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-12 text-center">
        <ArrowLeftRight className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
        <p className="text-lg font-semibold text-muted-foreground">
          No provisioning connections found
        </p>
        <p className="text-sm text-muted-foreground max-w-lg mx-auto">
          No enterprise application in this tenant has a provisioning job configured. If you
          expected one here, check the panel above — applications your account may not read
          are reported there.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <DataTableSearch
          placeholder="Search application, connector, status..."
          value={globalFilter}
          onChange={setGlobalFilter}
        />
        <div className="flex items-center gap-2">
          <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
          <ExportCsvButton
            // Sorted AND filtered, so the file matches the table's order.
            rows={table.getPrePaginationRowModel().rows.map((r) => r.original)}
            columns={csvColumns}
            filenamePrefix="scim-connections"
            disabled={isLoading}
          />
        </div>
      </div>

      <DataTableActiveFilters table={table} />

      <DataTable table={table} renderExpandedRow={renderExpandedScimRow} />
    </div>
  );
}
