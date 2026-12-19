import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getExpandedRowModel,
} from "@tanstack/react-table";
import type { ColumnFiltersState, SortingState } from "@tanstack/react-table";
import { Search } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { DataTable } from "@/components/data-table/DataTable";
import {
  getRoleClassificationColumns,
  type TierEntry,
  type TierKind,
} from "@/components/eam/RoleClassificationColumns";
import { RoleExpandedDetail } from "@/components/eam/RoleExpandedDetail";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TierBadge } from "@/components/tiering/TierBadge";
import { useCustomRoleVerdicts } from "@/hooks/useCustomRoleVerdicts";
import { AZURE_ROLES, ENTRA_ROLES, APPLICATION_PERMISSIONS } from "@/lib/tiering/roleTiering";

/** Tier filter options per tab: T0–T2 plus Unclassified (spec decision 38); Azure its three levels (ADR 0018). */
const TIER_OPTIONS: Record<TierKind, { value: string; label: string }[]> = {
  entra: [...["0", "1", "2"].map((t) => ({ value: `t${t}`, label: `T${t}` })), { value: "unclassified", label: "Unclassified" }],
  msgraph: [...["0", "1", "2"].map((t) => ({ value: `t${t}`, label: `T${t}` })), { value: "unclassified", label: "Unclassified" }],
  azure: ["0", "1", "2"].map((t) => ({ value: t, label: `Azure Level ${t}` })),
};

/** The rows of each tab, copied once because the table takes a mutable array. */
const ENTRIES: Record<TierKind, TierEntry[]> = {
  entra: [...ENTRA_ROLES],
  msgraph: [...APPLICATION_PERMISSIONS],
  azure: [...AZURE_ROLES],
};

/** One tab of Role Classification: search, tier filter and the table of one list of the tier data. */
function TierEntryTable({ kind }: { kind: TierKind }) {
  const entries = ENTRIES[kind];
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");

  const columns = useMemo(() => getRoleClassificationColumns(kind), [kind]);

  const table = useReactTable({
    data: entries,
    columns,
    state: { sorting, columnFilters, globalFilter },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowCanExpand: () => true,
    globalFilterFn: (row, _columnId, filterValue: string) =>
      row.original.name.toLowerCase().includes(filterValue.toLowerCase()),
  });

  const tierFilter = (columnFilters.find((f) => f.id === "tier")?.value as string | undefined) ?? "all";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={kind === "msgraph" ? "Search permissions…" : "Search roles…"}
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            className="w-64 pl-8"
          />
        </div>
        <Select
          value={tierFilter}
          onValueChange={(v) => setColumnFilters(v === "all" ? [] : [{ id: "tier", value: v }])}
        >
          <SelectTrigger className="w-40">
            <SelectValue placeholder={kind === "azure" ? "All levels" : "All tiers"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{kind === "azure" ? "All levels" : "All tiers"}</SelectItem>
            {TIER_OPTIONS[kind].map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">
          {table.getFilteredRowModel().rows.length} of {entries.length}
        </span>
      </div>
      <DataTable
        table={table}
        renderExpandedRow={(row) => <RoleExpandedDetail entry={row.original} />}
        emptyMessage="Nothing matches your filters."
      />
    </div>
  );
}

/**
 * The custom roles of this tenant with IDemFlow's verdict on each (ADR 0025): T0 when the role
 * can grant tenant-wide consent to a T0 Microsoft Graph application permission, Unknown when
 * its consent policy could not be read, Unclassified otherwise, always with the reason.
 */
function CustomRolesTable({ verdicts }: { verdicts: ReturnType<typeof useCustomRoleVerdicts> }) {
  const { data } = verdicts;
  if (!data) return <p className="text-sm text-muted-foreground">Reading the custom roles of this tenant…</p>;
  if (!data.ok) return <p className="text-sm text-amber-700 dark:text-amber-400">The custom roles could not be read: {data.reason}</p>;
  if (data.value.length === 0) return <p className="text-sm text-muted-foreground">No custom roles in this tenant.</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        IDemFlow judges one thing about a custom role: whether it can grant tenant-wide consent to a Microsoft Graph
        application permission rated T0. Every other custom role stays Unclassified, which is no all-clear.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Custom role</TableHead>
            <TableHead>Tier</TableHead>
            <TableHead>Why</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...data.value]
            .sort((a, b) => a.displayName.localeCompare(b.displayName))
            .map((v) => (
              <TableRow key={v.roleId}>
                <TableCell className="font-medium">{v.displayName}</TableCell>
                <TableCell>
                  <TierBadge tier={v.tier} />
                </TableCell>
                <TableCell className="whitespace-normal text-sm">{v.reason}</TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * Role Classification page (/tiering/roles).
 *
 * Every Entra role, Microsoft Graph application permission and Azure role in IDemFlow's
 * tier data (ADR 0017), with the rules that decided its tier (spec decisions 5, 34 and 38).
 * Those rows are the data shipped with this build. The fourth tab is the one thing read from
 * the tenant: its custom roles and the app consent policies they name (ADR 0025).
 */
export function TieringRolesPage() {
  const [searchParams] = useSearchParams();
  const verdicts = useCustomRoleVerdicts();
  const customCount = verdicts.data?.ok ? ` (${verdicts.data.value.length})` : "";
  return (
    <div className="space-y-6">
      <PageHeader title="Role Classification" />

      {/* ?tab=custom opens the custom roles, as Role Assignments links there (spec role-assignments-tasks, decision 11). */}
      <Tabs defaultValue={searchParams.get("tab") === "custom" ? "custom" : "entra"}>
        <TabsList>
          <TabsTrigger value="entra">Entra roles ({ENTRIES.entra.length})</TabsTrigger>
          <TabsTrigger value="msgraph">Graph application permissions ({ENTRIES.msgraph.length})</TabsTrigger>
          <TabsTrigger value="azure">Azure roles ({ENTRIES.azure.length})</TabsTrigger>
          <TabsTrigger value="custom">Custom roles in this tenant{customCount}</TabsTrigger>
        </TabsList>
        <TabsContent value="entra">
          <TierEntryTable kind="entra" />
        </TabsContent>
        <TabsContent value="msgraph">
          <TierEntryTable kind="msgraph" />
        </TabsContent>
        <TabsContent value="azure">
          <TierEntryTable kind="azure" />
        </TabsContent>
        <TabsContent value="custom">
          <CustomRolesTable verdicts={verdicts} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
