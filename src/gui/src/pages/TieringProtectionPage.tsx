import { useState, type ReactNode } from "react";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import { AlertTriangle, ExternalLink, Info, Loader2, RefreshCw, Search, Wrench } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { DomainDriftBanner } from "@/components/baselines/DomainDriftBanner";
import { DataTable, ROW_STEP } from "@/components/data-table/DataTable";
import { ProtectionKpiStrip } from "@/components/tiering/protection/ProtectionKpiStrip";
import { protectionBanner } from "@/components/tiering/protection/protectionBanner";
import { protectionColumns } from "@/components/tiering/protection/protectionColumns";
import { TakeoverPreconditionsSection } from "@/components/tiering/protection/TakeoverPreconditionsSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT0Protection } from "@/hooks/useT0Protection";
import type { ProtectionRow } from "@/lib/tiering/t0Protection";

const ENTRA_ADMIN_CENTER = "https://entra.microsoft.com";
const NO_ROWS: ProtectionRow[] = [];

/**
 * T0 Protection (/tiering/protection, ADR 0008): the T0-relevant objects of the tenant and,
 * for each, whether a role-assignable group protects it and whether Hard Deletion Protection
 * is set. Below them, as a section of its own, what turns a T1 role into a takeover path in
 * this tenant (ADR 0014). Read-only (decision 25): every finding says what to do, nothing
 * here does it.
 */
export function TieringProtectionPage() {
  const { protection, isLoading, isFetching, refetch } = useT0Protection();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [search, setSearch] = useState("");

  const rows = protection?.rows ?? NO_ROWS;
  const table = useReactTable({
    data: rows,
    columns: protectionColumns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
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
          primaryAction={{
            label: "Remediate",
            icon: Wrench,
            disabledReason:
              "T0 Protection is read-only: no baseline covers it. Each finding says what to do, in Entra or in the Microsoft Entra admin center.",
          }}
        />
      )}

      <ProtectionKpiStrip protection={protection} />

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

      <Notice icon={Info}>
        Best practice: one role-assignable group without a role that holds every T0 and T1 admin account, so lower roles
        cannot reset their credentials. Admin-account onboarding does not add accounts to it. Hard Deletion Protection is
        set in the{" "}
        <a href={ENTRA_ADMIN_CENTER} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">
          Microsoft Entra admin center
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>{" "}
        under Backup and recovery, Hard deletion protection: up to 20 objects per operation, and it cannot be undone.
      </Notice>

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
