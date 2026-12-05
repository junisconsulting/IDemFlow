import { useMemo, useEffect } from "react";
import { AlertCircle, Globe, RefreshCw } from "lucide-react";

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
  getAppProxyColumns,
  renderExpandedAppProxyRow,
  appProxyGlobalFilterFn,
} from "@/components/app-proxy/columns";
import {
  CERT_LABEL,
  PREAUTH_LABEL,
  SSO_MODE_LABEL,
  STATUS_LABEL,
  TIMEOUT_LABEL,
  appTypeLabel,
  certStatus,
  enumLabel,
  hasCustomDomain,
  publishingStatus,
  yesNo,
} from "@/lib/appProxy/appProxy";
import type { CsvColumn } from "@/lib/csv-export";
import type { AppProxyApp } from "@/types/appProxyApp";

// Unset values export as blank ("" — the empty marker every other CSV in the
// repo uses), never as the on-screen "—", so a spreadsheet filter on blanks works.
const csvColumns: CsvColumn<AppProxyApp>[] = [
  { header: "Application", accessor: (a) => a.displayName },
  { header: "App ID", accessor: (a) => a.appId },
  { header: "External URL", accessor: (a) => a.publishing?.externalUrl ?? "" },
  { header: "Internal URL", accessor: (a) => a.publishing?.internalUrl ?? "" },
  { header: "Custom Domain", accessor: (a) => (hasCustomDomain(a.publishing) ? "Yes" : "No") },
  { header: "Pre-authentication", accessor: (a) => enumLabel(PREAUTH_LABEL, a.publishing?.externalAuthenticationType, "") },
  { header: "SSO Mode", accessor: (a) => enumLabel(SSO_MODE_LABEL, a.publishing?.singleSignOnSettings?.singleSignOnMode, "") },
  { header: "Kerberos SPN", accessor: (a) => a.publishing?.singleSignOnSettings?.kerberosSignOnSettings?.kerberosServicePrincipalName ?? "" },
  { header: "Assignment Required", accessor: (a) => (a.assignmentRequired ? "Yes" : "No") },
  { header: "Status", accessor: (a) => STATUS_LABEL[publishingStatus(a)] },
  { header: "Certificate", accessor: (a) => CERT_LABEL[certStatus(a.publishing)] },
  { header: "Certificate Expiry", accessor: (a) => a.publishing?.verifiedCustomDomainCertificatesMetadata?.expiryDate ?? "" },
  { header: "Certificate Subject", accessor: (a) => a.publishing?.verifiedCustomDomainCertificatesMetadata?.subjectName ?? "" },
  { header: "Backend Timeout", accessor: (a) => enumLabel(TIMEOUT_LABEL, a.publishing?.applicationServerTimeout, "") },
  { header: "Backend Certificate Validation", accessor: (a) => yesNo(a.publishing?.isBackendCertificateValidationEnabled, "") },
  { header: "HttpOnly Cookie", accessor: (a) => yesNo(a.publishing?.isHttpOnlyCookieEnabled, "") },
  { header: "Secure Cookie", accessor: (a) => yesNo(a.publishing?.isSecureCookieEnabled, "") },
  { header: "Persistent Cookie", accessor: (a) => yesNo(a.publishing?.isPersistentCookieEnabled, "") },
  { header: "Translate Host Header", accessor: (a) => yesNo(a.publishing?.isTranslateHostHeaderEnabled, "") },
  { header: "Translate Links In Body", accessor: (a) => yesNo(a.publishing?.isTranslateLinksInBodyEnabled, "") },
  { header: "Continuous Access Evaluation", accessor: (a) => yesNo(a.publishing?.isContinuousAccessEvaluationEnabled, "") },
  { header: "Global Secure Access Client", accessor: (a) => yesNo(a.publishing?.isAccessibleViaZTNAClient, "") },
  { header: "Application Type", accessor: (a) => (a.publishing ? appTypeLabel(a.publishing.applicationType) : "") },
  { header: "SP Object ID", accessor: (a) => a.spId },
  { header: "Application Object ID", accessor: (a) => a.appObjectId ?? "" },
];

interface AppProxyTableProps {
  apps: AppProxyApp[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onFilteredCountChange?: (count: number) => void;
}

/**
 * The App Proxy inventory table: search, column filters, CSV export and an
 * expandable detail row per app. Owns the table state; the page owns the
 * data (same split as the SCIM and Devices tables).
 */
export function AppProxyTable({
  apps,
  isLoading,
  error,
  onRetry,
  onFilteredCountChange,
}: AppProxyTableProps) {
  const columns = useMemo(() => getAppProxyColumns(), []);

  const { table, globalFilter, setGlobalFilter, visibilityStorageKey } =
    useEntityTable({
      data: apps,
      columns,
      getRowId: (row) => row.spId,
      storageName: "app-proxy",
      // Inventory, not a health page: alphabetical is what an admin scans by
      // eye; the risky values are coloured and filterable instead of sorted
      // first.
      initialSorting: [{ id: "displayName", desc: false }],
      globalFilterFn: appProxyGlobalFilterFn,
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
          Failed to load Application Proxy applications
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
              {Array.from({ length: 8 }).map((_, i) => (
                <TableHead key={i}>
                  <Skeleton className="h-4 w-24" />
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 6 }).map((_, row) => (
              <TableRow key={row}>
                {Array.from({ length: 8 }).map((_, col) => (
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

  if (apps.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-12 text-center">
        <Globe className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
        <p className="text-lg font-semibold text-muted-foreground">
          No Application Proxy applications found
        </p>
        <p className="text-sm text-muted-foreground max-w-lg mx-auto">
          No enterprise application in this tenant is published through Microsoft Entra
          Application Proxy.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <DataTableSearch
          placeholder="Search application, external or internal URL..."
          value={globalFilter}
          onChange={setGlobalFilter}
        />
        <div className="flex items-center gap-2">
          <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
          <ExportCsvButton
            // Sorted AND filtered, so the file matches the table's order.
            rows={table.getPrePaginationRowModel().rows.map((r) => r.original)}
            columns={csvColumns}
            filenamePrefix="app-proxy"
          />
        </div>
      </div>

      <DataTableActiveFilters table={table} />

      <DataTable table={table} renderExpandedRow={renderExpandedAppProxyRow} />
    </div>
  );
}
