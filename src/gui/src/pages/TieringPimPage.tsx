import { useState, useMemo, useCallback } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
} from "@tanstack/react-table";
import type { SortingState, ColumnFiltersState, Row } from "@tanstack/react-table";
import {
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Users,
  AlertTriangle,
  Search,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { DataTable } from "@/components/data-table/DataTable";
import { PimPolicyComplianceCard } from "@/components/eam/PimPolicyComplianceCard";
import { DomainDriftBanner } from "@/components/baselines/DomainDriftBanner";
import type { DomainDriftSeverity } from "@/components/baselines/DomainDriftBanner";
import { getPimAssignmentColumns } from "@/components/eam/PimAssignmentColumns";
import type { LastActivationLookup } from "@/components/eam/PimAssignmentColumns";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePimRoleAssignments } from "@/hooks/usePimRoleAssignments";
import { usePimPolicies } from "@/hooks/usePimPolicies";
import { useConditionalAccessPolicies } from "@/hooks/useConditionalAccessPolicies";
import { enforcedAuthContexts, rolesForTier } from "@/lib/eam/pimCompliance";
import { usePimActivationHistory } from "@/hooks/usePimActivationHistory";
import { daysSince, formatRelativeTime, formatDateTime, getStalenessColorClass } from "@/lib/dateUtils";
import { TIER_PIM_CONFIG } from "@/config/tieringConfig";
import type { Tier } from "@/lib/tiers";
import { TIER_BORDER } from "@/lib/tiers";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import type { CsvColumn } from "@/lib/csv-export";
import type { PimActiveAssignment } from "@/types/pim";

/**
 * Build CSV columns for the active assignments export. Takes the
 * activation-history lookup so the exported file carries the same
 * "Last Activation" data the table shows.
 */
function buildAssignmentCsvColumns(
  getLastActivation: LastActivationLookup,
): CsvColumn<PimActiveAssignment>[] {
  return [
    { header: "Principal", accessor: (r) => r.principalDisplayName ?? r.principalId },
    { header: "Role", accessor: (r) => r.roleDisplayName ?? r.roleDefinitionId },
    { header: "Type", accessor: (r) => r.assignmentType },
    { header: "Scope", accessor: (r) => r.directoryScopeId },
    { header: "Expires", accessor: (r) => r.endDateTime ?? "Never" },
    {
      header: "Last Activation",
      accessor: (r) =>
        getLastActivation(r.principalId, r.roleDefinitionId, r.directoryScopeId) ??
        "Not recorded",
    },
  ];
}

/**
 * PIM Overview page (/tiering/pim).
 * Shows PIM role assignments (eligible + active), policy compliance per tier,
 * and highlights anti-patterns like permanent active assignments. Which roles a
 * tier holds comes from IDemFlow's tier data (rolesForTier).
 */
export function TieringPimPage() {
  const {
    eligible,
    active,
    summary,
    isLoading: assignmentsLoading,
    error: assignmentsError,
    refetch: refetchAssignments,
  } = usePimRoleAssignments();

  const {
    policies,
    isLoading: policiesLoading,
    error: policiesError,
    refetch: refetchPolicies,
  } = usePimPolicies();

  // CA policies decide whether an authentication context on activation
  // counts as MFA. Loading or failed = not read (null), never "none".
  const {
    policies: caPolicies,
    isLoading: caLoading,
    error: caError,
    refetch: refetchCaPolicies,
  } = useConditionalAccessPolicies();
  const enforcedContexts = useMemo(
    () => (caLoading || caError ? null : enforcedAuthContexts(caPolicies)),
    [caLoading, caError, caPolicies],
  );

  // Durable "last PIM activation" history. This is a secondary
  // enrichment — its loading/error state must NOT block the page, since
  // the assignments tables are fully usable without it.
  const {
    getLastActivation,
    error: activationError,
    refetch: refetchActivation,
  } = usePimActivationHistory();

  const isLoading = assignmentsLoading || policiesLoading;
  const error = assignmentsError || policiesError;

  // Active assignments table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");

  const columns = useMemo(
    () => getPimAssignmentColumns(getLastActivation),
    [getLastActivation]
  );

  // CSV columns depend on the activation lookup so the export stays in
  // sync with the table's "Last Activation" column.
  const assignmentCsvColumns = useMemo(
    () => buildAssignmentCsvColumns(getLastActivation),
    [getLastActivation]
  );

  const table = useReactTable({
    data: active,
    columns,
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
        (row.original.principalDisplayName?.toLowerCase().includes(search) ?? false) ||
        (row.original.roleDisplayName?.toLowerCase().includes(search) ?? false)
      );
    },
  });

  // Sorted AND filtered rows for the CSV export, in the table's order.
  const filteredRows = table.getPrePaginationRowModel().rows.map((r) => r.original);

  const getRowClassName = useCallback(
    (row: Row<PimActiveAssignment>) => {
      const tier = entraRoleTier(row.original.roleDefinitionId);
      if (!tier) return undefined;
      return `border-l-4 ${TIER_BORDER[tier]}`;
    },
    []
  );

  const handleRefetch = async () => {
    await Promise.all([
      refetchAssignments(),
      refetchPolicies(),
      refetchActivation(),
      refetchCaPolicies(),
    ]);
  };

  /**
   * Context note for the "Last Activation" column. Graph only retains
   * ~30 days of PIM activations, so the tool records them durably and
   * the history grows over time — until then many rows show "—". If the
   * Graph sync or the recorded history itself could not be read (e.g.
   * missing scope consent, refused sign-in) we surface that explicitly
   * rather than letting the column look silently empty.
   */
  const activationNote = activationError ? (
    <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5" />
      Last Activation is incomplete: {activationError}. A role showing “—”
      may have been activated — that part of the history is unknown here.
    </div>
  ) : (
    <p className="text-xs text-muted-foreground">
      <strong>Last Activation</strong> is built from PIM activation history
      this tool records over time (Microsoft Graph only retains ~30 days).
      Roles activated before tracking began show “—” until enough history
      accumulates. Amber = no activation in 90 days, red = 180 days.
    </p>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="PIM Overview"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefetch}
            disabled={isLoading}
          >
            <RefreshCw
              className={`mr-1.5 h-4 w-4 ${isLoading ? "animate-spin" : ""}`}
            />
            {isLoading ? "Loading…" : "Refresh"}
          </Button>
        }
      />

      {/* Error */}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Drift summary — Phase 1 surfaces the permanent-active anti-pattern
          as the primary signal because that is the metric the tier best
          practices treat as a hard violation (max 2 = Break Glass). Per-tier
          policy compliance lives in the Policy Compliance tab below. */}
      {(() => {
        const driftCount = Math.max(summary.permanentActive - 2, 0);
        const severity: DomainDriftSeverity = isLoading
          ? "info"
          : driftCount > 0
            ? "critical"
            : "ok";
        return (
          <DomainDriftBanner
            title={
              severity === "ok"
                ? "PIM aligned with the tier best practices"
                : "PIM permanent-active anti-pattern detected"
            }
            description={
              severity === "ok"
                ? "Per-tier policy compliance is shown below in the Policy Compliance tab."
                : "The tier best practices allow up to 2 permanent active assignments held directly by users (Break Glass only). Per-tier policy compliance is shown below."
            }
            counts={{ drift: driftCount }}
            severity={severity}
            primaryAction={{
              label: "Apply baseline",
              icon: Wrench,
              disabledReason:
                "Applying the PIM baseline is not supported yet — fix the findings in PIM directly.",
            }}
          />
        );
      })()}

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Eligible Assignments"
          value={summary.totalEligible}
          subtitle={`Across ${summary.rolesWithEligible} roles`}
          icon={KeyRound}
        />
        <KpiCard
          title="Active Assignments"
          value={summary.totalActive}
          subtitle={`${summary.currentlyActivated} activated, ${summary.permanentActive} permanent user`}
          icon={ShieldCheck}
        />
        <KpiCard
          title="Permanent User Assignments"
          value={summary.permanentActive}
          subtitle={
            summary.permanentActive > 2
              ? "Anti-pattern: only Break Glass should be permanent"
              : "Expected: Break Glass accounts"
          }
          icon={summary.permanentActive > 2 ? AlertTriangle : ShieldAlert}
        />
        <KpiCard
          title="Currently Activated"
          value={summary.currentlyActivated}
          subtitle="Time-limited activations"
          icon={Users}
        />
      </div>

      {/* Permanent active warning */}
      {summary.permanentActive > 2 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          <strong>Governance concern:</strong> {summary.permanentActive} permanent
          active role assignments held directly by users detected. The tier best practices recommend
          zero standing privileges except for Break Glass accounts (max 2).
        </div>
      )}

      <Tabs defaultValue="assignments">
        <TabsList>
          <TabsTrigger value="assignments">
            Active Assignments ({active.length})
          </TabsTrigger>
          <TabsTrigger value="eligible">
            Eligible Assignments ({eligible.length})
          </TabsTrigger>
          <TabsTrigger value="policies">
            Policy Compliance
          </TabsTrigger>
        </TabsList>

        {/* Active Assignments Tab */}
        <TabsContent value="assignments" className="space-y-4">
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
                (columnFilters.find((f) => f.id === "assignmentType")?.value as string) ?? "all"
              }
              onValueChange={(v) =>
                setColumnFilters((prev) => {
                  const filtered = prev.filter((f) => f.id !== "assignmentType");
                  return v === "all" ? filtered : [...filtered, { id: "assignmentType", value: v }];
                })
              }
            >
              <SelectTrigger className="w-36">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                <SelectItem value="Assigned">Permanent</SelectItem>
                <SelectItem value="Activated">Activated</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={
                (columnFilters.find((f) => f.id === "tier")?.value as string) ?? "all"
              }
              onValueChange={(v) =>
                setColumnFilters((prev) => {
                  const filtered = prev.filter((f) => f.id !== "tier");
                  return v === "all" ? filtered : [...filtered, { id: "tier", value: v }];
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

            <ExportCsvButton
              rows={filteredRows}
              columns={assignmentCsvColumns}
              filenamePrefix="pim-active-assignments"
              disabled={isLoading}
            />
          </div>

          {activationNote}

          {isLoading ? (
            <div className="space-y-2">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-md border bg-muted" />
              ))}
            </div>
          ) : (
            <DataTable
              table={table}
              getRowClassName={getRowClassName}
              emptyMessage="No active role assignments found."
            />
          )}
        </TabsContent>

        {/* Eligible Assignments Tab */}
        <TabsContent value="eligible" className="space-y-4">
          {activationNote}

          {assignmentsLoading ? (
            <div className="space-y-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-md border bg-muted" />
              ))}
            </div>
          ) : eligible.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No eligible role assignments found. PIM may not be configured.
            </p>
          ) : (
            <div className="rounded-md border">
              <div className="max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-background border-b">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">Principal</th>
                      <th className="px-4 py-2 text-left font-medium">Role</th>
                      <th className="px-4 py-2 text-left font-medium">Scope</th>
                      <th className="px-4 py-2 text-left font-medium">Last Activation</th>
                      <th className="px-4 py-2 text-left font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {eligible.map((e) => (
                      <tr key={e.id} className="border-b last:border-0">
                        <td className="px-4 py-2 font-medium">
                          {e.principalDisplayName ?? e.principalId}
                        </td>
                        <td className="px-4 py-2">
                          {e.roleDisplayName ?? e.roleDefinitionId}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-muted-foreground">
                          {e.directoryScopeId === "/" ? "Tenant-wide" : e.directoryScopeId}
                        </td>
                        {/* Last Activation — see the durable activation
                            history note above the table. */}
                        {(() => {
                          const iso = getLastActivation(
                            e.principalId,
                            e.roleDefinitionId,
                            e.directoryScopeId,
                          );
                          const days = daysSince(iso);
                          return (
                            <td
                              className={`px-4 py-2 text-xs ${getStalenessColorClass(days)}`}
                              title={
                                iso
                                  ? `Last activated: ${formatDateTime(iso)}`
                                  : "No PIM activation recorded yet — history builds up over time"
                              }
                            >
                              {iso ? formatRelativeTime(iso) : "—"}
                            </td>
                          );
                        })()}
                        <td className="px-4 py-2 text-xs text-muted-foreground">
                          {e.status ?? "Active"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </TabsContent>

        {/* Policy Compliance Tab */}
        <TabsContent value="policies" className="space-y-4">
          {/* The reason behind "could not be read" in an authentication-context check */}
          {caError && (
            <p className="text-xs text-muted-foreground">
              Conditional Access policies could not be read: {caError}
            </p>
          )}
          {policiesLoading || caLoading ? (
            <div className="grid gap-4 sm:grid-cols-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-48 animate-pulse rounded-lg border bg-muted" />
              ))}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-1 lg:grid-cols-3">
              {(["t0", "t1", "t2"] as Tier[]).map((tier) => {
                const config = TIER_PIM_CONFIG.find((c) => c.tier === tier);
                if (!config) return null;
                return (
                  <PimPolicyComplianceCard
                    key={tier}
                    tier={tier}
                    rolesInTier={rolesForTier(tier)}
                    targetConfig={config}
                    policies={policies}
                    enforcedContexts={enforcedContexts}
                  />
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
