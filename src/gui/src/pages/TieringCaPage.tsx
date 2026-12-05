import { useMemo, useState } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
} from "@tanstack/react-table";
import type { SortingState, ColumnFiltersState } from "@tanstack/react-table";
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  FileWarning,
  Search,
  RefreshCw,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { DataTable } from "@/components/data-table/DataTable";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { CaGovernanceCard } from "@/components/eam/CaGovernanceCard";
import {
  buildCaPolicyColumns,
  caPolicyExclusions,
  caPolicyTarget,
  type PrincipalNames,
} from "@/components/eam/CaPolicyColumns";
import { DomainDriftBanner } from "@/components/baselines/DomainDriftBanner";
import type { DomainDriftSeverity } from "@/components/baselines/DomainDriftBanner";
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
import { useConditionalAccessPolicies } from "@/hooks/useConditionalAccessPolicies";
import { useCaGovernanceVerify } from "@/hooks/useCaGovernanceVerify";
import { useDirectoryObjectNames } from "@/hooks/useDirectoryObjectNames";
import type { CsvColumn } from "@/lib/csv-export";
import type { CaPolicy } from "@/types/conditionalAccess";
import { CA_STATE_LABEL } from "@/types/conditionalAccess";

/**
 * CSV columns for CA policy export.
 *
 * A factory, for the same reason the table columns are one: the target
 * and exclusion cells need resolved names. It shares
 * `caPolicyTarget`/`caPolicyExclusions` with the table so the export
 * cannot state something different from what the admin saw — but it
 * passes no truncation limit, because a spreadsheet has no width
 * problem and a "+3 more" in an audit export is worthless.
 *
 * These two columns replace the former "Include Roles" / "Exclude
 * Users" counts, which named nobody and covered only half of each axis
 * (roles but not groups, users but not groups).
 */
function buildCaCsvColumns(names: PrincipalNames): CsvColumn<CaPolicy>[] {
  return [
    { header: "Name", accessor: (r) => r.displayName },
    { header: "State", accessor: (r) => CA_STATE_LABEL[r.state] },
    { header: "Created", accessor: (r) => r.createdDateTime },
    { header: "Modified", accessor: (r) => r.modifiedDateTime },
    {
      header: "Grant Controls",
      accessor: (r) => {
        const controls = r.grantControls?.builtInControls ?? [];
        const strength = r.grantControls?.authenticationStrength?.displayName;
        return [strength, ...controls].filter(Boolean).join(", ") || "None";
      },
    },
    { header: "Target", accessor: (r) => caPolicyTarget(r, names) },
    { header: "Exclusions", accessor: (r) => caPolicyExclusions(r, names) },
  ];
}

/**
 * Conditional Access Audit page (/tiering/ca).
 *
 * Two halves: the Governance tab is the detail view of the baseline CA
 * checks — snapshot drift, break-glass exclusion coverage, naming — and
 * is where the admin configures what those checks compare against. The
 * All Policies tab is the plain inventory.
 *
 * The page does NOT compute its own verdict. It runs the same engine
 * Configuration Management runs (`useCaGovernanceVerify`), so the two
 * screens cannot disagree about whether the tenant is compliant. It is
 * read-only throughout: a wrong write to a CA policy can lock every
 * admin out of the tenant, so there is no apply path here at all.
 */
export function TieringCaPage() {
  const { policies, summary, isLoading, error, refetch } =
    useConditionalAccessPolicies();

  // Table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");

  // Every principal any policy targets or excludes, resolved in one
  // batch. The table showed bare counts before ("3 group(s)"), which
  // names nobody and breaks the no-raw-ids rule the moment a GUID has
  // to be shown at all.
  const principalIds = useMemo(
    () =>
      policies.flatMap((p) => [
        ...(p.conditions.users?.includeGroups ?? []),
        ...(p.conditions.users?.excludeGroups ?? []),
        ...(p.conditions.users?.includeUsers ?? []).filter(
          (u) => u !== "All" && u !== "None",
        ),
        ...(p.conditions.users?.excludeUsers ?? []),
      ]),
    [policies],
  );
  const { names: principalNames } = useDirectoryObjectNames(principalIds);
  const columns = useMemo(
    () => buildCaPolicyColumns(principalNames),
    [principalNames],
  );
  const csvColumns = useMemo(
    () => buildCaCsvColumns(principalNames),
    [principalNames],
  );

  const table = useReactTable({
    data: policies,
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
      return row.original.displayName.toLowerCase().includes(search);
    },
  });

  // Sorted AND filtered rows for the CSV export, in the table's order.
  const filteredRows = table.getPrePaginationRowModel().rows.map((r) => r.original);
  const nearBudgetLimit = summary.budgetRemaining <= 25;

  // The banner reads the same engine result the Governance tab renders,
  // so the page's headline and its detail cannot contradict each other.
  // Severity follows the worst check: a break-glass gap can lock every
  // admin out, while a naming deviation is a documentation problem.
  const governance = useCaGovernanceVerify();
  const bannerSeverity: DomainDriftSeverity = isLoading
    ? "info"
    : governance.severity;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Conditional Access Audit"
        actions={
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
        }
      />

      {/* Errors — the policy read and the governance checks fail
          independently, and a failed check must not look like a clean
          result. Both land in the same block. */}
      {(error || governance.error) && (
        <div className="space-y-2">
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {error}
            </div>
          )}
          {governance.error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              Conditional Access checks could not run: {governance.error}
            </div>
          )}
        </div>
      )}

      {/* Drift summary — sits at the top of every domain page so the admin
          sees the baseline alignment at a glance. No Apply CTA here, and
          not as a gated one either: these checks are read-only for good,
          because a wrong write to a CA policy can lock every admin out
          of the tenant. Remediation happens in the Entra portal. */}
      <DomainDriftBanner
        title={
          bannerSeverity === "ok"
            ? "Conditional Access matches your desired state"
            : bannerSeverity === "info"
              ? "Conditional Access governance is not configured yet"
              : "Conditional Access findings"
        }
        description="Checked against your approved snapshot, your declared break-glass accounts, and your naming schema. Read-only — nothing is written back to the tenant."
        counts={{
          matches: governance.counts.matches,
          drift: governance.counts.drift,
          missing: governance.counts.missing,
          errors: governance.counts.errors,
        }}
        severity={bannerSeverity}
      />

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Enforced"
          value={summary.enforced}
          subtitle="Active CA policies"
          icon={ShieldCheck}
        />
        <KpiCard
          title="Report-Only"
          value={summary.reportOnly}
          subtitle={
            summary.reportOnly > 0
              ? "Review and enforce when ready"
              : "None in report-only mode"
          }
          icon={FileWarning}
        />
        <KpiCard
          title="Disabled"
          value={summary.disabled}
          subtitle={
            summary.disabled > 0
              ? "Review whether these should be removed"
              : "No disabled policies"
          }
          icon={ShieldAlert}
        />
        <KpiCard
          title="Policy Budget"
          value={`${summary.budgetUsed} / 195`}
          subtitle={`${summary.budgetRemaining} remaining`}
          icon={nearBudgetLimit ? AlertTriangle : ShieldCheck}
        />
      </div>

      {/* Budget warning */}
      {nearBudgetLimit && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          <strong>CA Policy Budget:</strong> {summary.budgetUsed}/195 policies
          used. Only {summary.budgetRemaining} remaining. Review and consolidate
          disabled policies to free up capacity.
        </div>
      )}

      <Tabs defaultValue="governance">
        <TabsList>
          <TabsTrigger value="governance">Governance</TabsTrigger>
          <TabsTrigger value="all">
            All Policies ({summary.total})
          </TabsTrigger>
        </TabsList>

        {/* Governance Tab — the detail view of the baseline checks */}
        <TabsContent value="governance" className="space-y-4">
          {isLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-lg border bg-muted"
                />
              ))}
            </div>
          ) : (
            <CaGovernanceCard
              policies={policies}
              result={governance.result}
              isVerifying={governance.isVerifying}
            />
          )}
        </TabsContent>

        {/* All Policies Tab */}
        <TabsContent value="all" className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search policies…"
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                className="w-64 pl-8"
              />
            </div>

            <Select
              value={
                (columnFilters.find((f) => f.id === "state")
                  ?.value as string) ?? "all"
              }
              onValueChange={(v) =>
                setColumnFilters((prev) => {
                  const filtered = prev.filter((f) => f.id !== "state");
                  return v === "all"
                    ? filtered
                    : [...filtered, { id: "state", value: v }];
                })
              }
            >
              <SelectTrigger className="w-36">
                <SelectValue placeholder="All states" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All states</SelectItem>
                <SelectItem value="enabled">Enforced</SelectItem>
                <SelectItem value="enabledForReportingButNotEnforced">
                  Report-Only
                </SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
              </SelectContent>
            </Select>

            <ExportCsvButton
              rows={filteredRows}
              columns={csvColumns}
              filenamePrefix="ca-policies"
              disabled={isLoading}
            />
          </div>

          {isLoading ? (
            <div className="space-y-2">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="h-12 animate-pulse rounded-md border bg-muted"
                />
              ))}
            </div>
          ) : (
            <DataTable
              table={table}
              emptyMessage="No Conditional Access policies found."
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
