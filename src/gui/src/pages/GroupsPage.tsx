import { useState, useCallback, useMemo } from "react";
import type { Row, RowSelectionState, ColumnDef } from "@tanstack/react-table";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getExpandedRowModel,
  getPaginationRowModel,
} from "@tanstack/react-table";
import type { SortingState, ColumnFiltersState, VisibilityState } from "@tanstack/react-table";
import {
  FolderClosed,
  FolderOpen,
  Plus,
  RefreshCw,
  ShieldAlert,
  AlertTriangle,
  Download,
  Trash2,
  UserX,
  Database,
} from "lucide-react";
import { toast } from "sonner";
import { useSearchParams } from "react-router-dom";
import { PageHeader } from "@/components/layout/PageHeader";
import { KpiCard } from "@/components/dashboard/KpiCard";
import {
  DataTable,
  DataTableActiveFilters,
  DataTableColumnVisibility,
  DataTableSearch,
  BulkActionsBar,
  SelectAllButton,
  createSelectColumn,
  ROW_STEP,
} from "@/components/data-table";
import type { BulkAction } from "@/components/data-table";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { getGroupColumns } from "@/components/groups/GroupColumns";
import { useGroupNamingConvention } from "@/hooks/useNamingConvention";
import { GroupExpandedDetail } from "@/components/groups/GroupExpandedDetail";
import { CreateGroupDialog } from "@/components/groups/CreateGroupDialog";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { groupSignalsFor } from "@/components/groups/GroupSignalBadges";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DeleteGroupDialog } from "@/components/groups/DeleteGroupDialog";
import { GroupLifecycleActionDialog } from "@/components/groups/GroupLifecycleActionDialog";
import { useGroups } from "@/hooks/useGroups";
import type { EnrichedGroup } from "@/hooks/useGroups";
import { useGroupActions } from "@/hooks/useGroupActions";
import { useColumnVisibility, withFilteredColumnsShown } from "@/hooks/useColumnVisibility";
import { useSettings } from "@/contexts/SettingsContext";
import type { GroupsDataScopePatch } from "@/contexts/SettingsContext";
import { getErrorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { TIER_BORDER, TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";
import type { CsvColumn } from "@/lib/csv-export";
import type { CreateGroupPayload } from "@/types/group";
import { groupUrlFilters } from "@/lib/listUrlFilters";

/** Managed-lens options: which slice of the loaded groups the table shows */
type GroupLens = "all" | "managed" | "unmanaged";

/** KPI subtitle that admits the groups the count could not include, so a
 *  low Ownerless/Empty number is never read as "the rest are fine". */
function withUnchecked(label: string, unchecked: number): string {
  return unchecked > 0 ? `${label} · ${unchecked} not checked` : label;
}

/** CSV columns for group export */
const GROUP_CSV_COLUMNS: CsvColumn<EnrichedGroup>[] = [
  { header: "Display Name", accessor: (r) => r.displayName },
  { header: "Category", accessor: (r) => r.category },
  { header: "Managed (grp-*)", accessor: (r) => r.isManaged },
  { header: "Family", accessor: (r) => r.parsed.family ?? "" },
  { header: "Tier", accessor: (r) => r.parsed.tier ?? "" },
  { header: "Scope", accessor: (r) => r.parsed.scope ?? "" },
  { header: "Role", accessor: (r) => r.parsed.roleName ?? "" },
  { header: "Role-Assignable", accessor: (r) => r.isAssignableToRole },
  {
    header: "Nesting Blocked",
    // Security groups only — blank where the property does not apply
    accessor: (r) => (r.category === "security" ? r.disableNesting === true : ""),
  },
  {
    header: "Membership",
    accessor: (r) =>
      r.isDynamic
        ? r.membershipRuleProcessingState === "Paused"
          ? "Dynamic (paused)"
          : "Dynamic"
        : "Assigned",
  },
  { header: "Visibility", accessor: (r) => r.visibility ?? "" },
  { header: "Members", accessor: (r) => r.memberCount ?? "" },
  { header: "Owner Count", accessor: (r) => (r.owners ? r.owners.length : "") },
  {
    header: "Owner Names",
    accessor: (r) => r.owners?.map((o) => o.displayName).join("; ") ?? "",
  },
  { header: "Synced", accessor: (r) => !!r.onPremisesSyncEnabled },
  {
    header: "Signals",
    accessor: (r) => groupSignalsFor(r).map((s) => s.label).join("; "),
  },
  { header: "Description", accessor: (r) => r.description ?? "" },
  { header: "Created", accessor: (r) => r.createdDateTime },
  { header: "Naming Valid", accessor: (r) => (r.isManaged ? r.parsed.valid : "") },
];

// Hidden by default: the naming-convention columns are empty for most rows
// once ALL groups are listed, and Source/Visibility describe group kinds the
// Data scope excludes by default. The Columns menu re-shows them — which is
// also how their header filters are reached.
const GROUP_VISIBILITY_DEFAULTS: VisibilityState = {
  source: false,
  visibility: false,
  family: false,
  scope: false,
  roleName: false,
  description: false,
};

/**
 * Groups management page — lists ALL directory groups of the tenant,
 * enriches them with member counts, owners and governance signals,
 * parses the naming convention for managed (grp-*) groups, and allows
 * creating new groups via a guided name builder.
 */
export function GroupsPage() {
  const {
    groups,
    stats,
    roleAssignableTotalCount,
    isLoading,
    isRefetching,
    error,
    enrichment,
    refetch,
    updateGroupOwners,
    updateGroupDescription,
  } = useGroups();
  const { createGroup, deleteGroup } = useGroupActions();
  const { settings, saveGroupsDataScope, serverConfig, configHold } = useSettings();

  // Filters and lens a link put into the URL, read once when the page opens
  const [searchParams] = useSearchParams();
  const [fromUrl] = useState(() => groupUrlFilters(searchParams));

  // Table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(fromUrl.columnFilters);
  const [globalFilter, setGlobalFilter] = useState("");
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [columnVisibility, onColumnVisibilityChange, visibilityStorageKey] =
    useColumnVisibility("groups", GROUP_VISIBILITY_DEFAULTS);

  // Managed lens — a client-side slice of the always-fully-loaded dataset
  const [lens, setLens] = useState<GroupLens>(fromUrl.lens);
  const lensGroups = useMemo(() => {
    if (lens === "all") return groups;
    return groups.filter((g) => (lens === "managed" ? g.isManaged : !g.isManaged));
  }, [groups, lens]);

  // Data-scope toggles — server-persisted admin decision, not UI state
  const [isSavingScope, setIsSavingScope] = useState(false);
  const handleScopeChange = useCallback(
    async (patch: GroupsDataScopePatch) => {
      setIsSavingScope(true);
      try {
        // The query key includes the scope, so the list refetches on change
        await saveGroupsDataScope(patch);
      } catch (err) {
        toast.error(getErrorMessage(err));
      } finally {
        setIsSavingScope(false);
      }
    },
    [saveGroupsDataScope]
  );

  // Excluded kinds drive both the trigger badge and the hint below the
  // filters — an empty-looking table must never be a silent mystery.
  const excludedScopes = useMemo(() => {
    const excluded: string[] = [];
    if (!settings.includeM365Groups) excluded.push("Microsoft 365");
    if (!settings.includeOnPremSyncedGroups) excluded.push("on-premises synced");
    return excluded;
  }, [settings.includeM365Groups, settings.includeOnPremSyncedGroups]);

  // Create dialog state
  const [createOpen, setCreateOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // Bulk delete state
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [isBulkRunning, setIsBulkRunning] = useState(false);

  // Row-action dialog state — page-level singletons driven by a target, the
  // same shape the device/user/app lifecycle dialogs use.
  const [deleteTarget, setDeleteTarget] = useState<EnrichedGroup | null>(null);
  const [notifyTarget, setNotifyTarget] = useState<EnrichedGroup | null>(null);
  // Rows with a delete in flight — dims the row and spins its menu trigger.
  const [pendingGroupIds, setPendingGroupIds] = useState<ReadonlySet<string>>(
    new Set()
  );

  /** Add/remove one id from the in-flight set, immutably. */
  const setPending = useCallback((groupId: string, pending: boolean) => {
    setPendingGroupIds((prev) => {
      const next = new Set(prev);
      if (pending) next.add(groupId);
      else next.delete(groupId);
      return next;
    });
  }, []);

  /** Delete one group. Shared by the plain Delete action and the notify
   *  dialog, so both request the same scopes and report the same errors. */
  const performDelete = useCallback(
    async (group: EnrichedGroup) => {
      setPending(group.id, true);
      try {
        // Role-assignable groups need the extra directory-role scope
        await deleteGroup(group.id, group.isAssignableToRole);
      } finally {
        setPending(group.id, false);
      }
    },
    [deleteGroup, setPending]
  );

  /** Plain single-row delete (no notification). */
  const handleRowDelete = useCallback(
    async (group: EnrichedGroup) => {
      try {
        await performDelete(group);
        toast.success(`Deleted "${group.displayName}" (recoverable for 30 days)`);
        refetch();
      } catch (err) {
        toast.error(getErrorMessage(err));
      }
    },
    [performDelete, refetch]
  );

  const convention = useGroupNamingConvention();

  const rowActions = useMemo(
    () => ({
      onDelete: (group: EnrichedGroup) => setDeleteTarget(group),
      onDeleteAndNotify: (group: EnrichedGroup) => setNotifyTarget(group),
    }),
    []
  );

  // Prepend the shared bulk-select column so the table gains per-row
  // checkboxes plus the header "select all" checkbox. Kept in a memo so
  // the column array identity is stable across renders; updateGroupOwners
  // is the cache-patch path for the Owners popover (no table refetch).
  const columns = useMemo<ColumnDef<EnrichedGroup, unknown>[]>(
    () => [
      createSelectColumn<EnrichedGroup>((r) => r.displayName),
      ...(getGroupColumns(
        updateGroupOwners,
        convention,
        rowActions,
        pendingGroupIds
      ) as ColumnDef<EnrichedGroup, unknown>[]),
    ],
    [updateGroupOwners, convention, rowActions, pendingGroupIds]
  );

  const table = useReactTable({
    data: lensGroups,
    columns,
    state: { sorting, columnFilters, globalFilter, rowSelection, columnVisibility: withFilteredColumnsShown(columnVisibility, columnFilters) },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange,
    enableRowSelection: true,
    // Stable row id so a selection survives a refetch (important after a
    // bulk delete, which refetches the list).
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowCanExpand: () => true,
    // Bounded rendering (DataTable's "Show more"), index pinned at 0. Without
    // autoResetPageIndex: false every enrichment patch would reset it and
    // re-render all rows a second time.
    getPaginationRowModel: getPaginationRowModel(),
    // Reset to defaults in the Columns menu falls back to initialState
    initialState: {
      pagination: { pageIndex: 0, pageSize: ROW_STEP },
      columnVisibility: GROUP_VISIBILITY_DEFAULTS,
    },
    autoResetPageIndex: false,
    globalFilterFn: (row, _columnId, filterValue: string) => {
      const search = filterValue.toLowerCase();
      const g = row.original;
      return (
        g.displayName.toLowerCase().includes(search) ||
        (g.description?.toLowerCase().includes(search) ?? false) ||
        (g.mail?.toLowerCase().includes(search) ?? false) ||
        (g.parsed.roleName?.toLowerCase().includes(search) ?? false) ||
        (g.parsed.scope?.toLowerCase().includes(search) ?? false) ||
        (g.parsed.family?.toLowerCase().includes(search) ?? false)
      );
    },
  });

  const filteredCount = table.getFilteredRowModel().rows.length;
  // Sorted AND filtered rows for the CSV export, in the table's order.
  const filteredRows = table.getPrePaginationRowModel().rows.map((r) => r.original);

  // ── Bulk selection ────────────────────────────────────────────────
  // Filtered selected model: only act on rows visible under the current
  // filter. Selection survives filter changes (stable row id, not cleared),
  // so the unfiltered model would delete groups selected under a prior filter.
  const selectedRows = table.getFilteredSelectedRowModel().rows;
  const selectedGroups = useMemo(
    () => selectedRows.map((r) => r.original),
    [selectedRows]
  );

  // Synced groups cannot be deleted from the cloud — split them out so the
  // delete flow only touches cloud groups and says so.
  const deletableSelected = useMemo(
    () => selectedGroups.filter((g) => !g.onPremisesSyncEnabled),
    [selectedGroups]
  );
  const syncedSelected = useMemo(
    () => selectedGroups.filter((g) => g.onPremisesSyncEnabled),
    [selectedGroups]
  );

  /** Clear the current row selection */
  const clearSelection = useCallback(() => {
    setRowSelection({});
  }, []);

  /** Export only the currently selected rows to CSV, in the table's sort order */
  const handleBulkExport = useCallback(() => {
    const rows = table
      .getPrePaginationRowModel()
      .rows.filter((r) => r.getIsSelected())
      .map((r) => r.original);
    const csv = toCsvString(GROUP_CSV_COLUMNS, rows);
    downloadCsv(csv, buildCsvFilename("groups-selected"));
    toast.success(`Exported ${rows.length} group(s) to CSV`);
  }, [table]);

  /** Delete every deletable selected group, one Graph call per group */
  const runBulkDelete = useCallback(async () => {
    setIsBulkRunning(true);
    let ok = 0;
    let failed = 0;
    for (const group of deletableSelected) {
      try {
        // Same escalation as the row action — a role-assignable group needs
        // RoleManagement.ReadWrite.Directory or Graph answers 403.
        await deleteGroup(group.id, group.isAssignableToRole);
        ok++;
      } catch {
        failed++;
      }
    }
    setIsBulkRunning(false);
    setBulkDeleteOpen(false);
    if (failed === 0) {
      toast.success(`Deleted ${ok} group${ok === 1 ? "" : "s"}`);
    } else if (ok === 0) {
      toast.error(`Delete failed for all ${failed} groups`);
    } else {
      toast.warning(`Deleted ${ok}, failed for ${failed}`);
    }
    clearSelection();
    refetch();
  }, [deletableSelected, deleteGroup, clearSelection, refetch]);

  const bulkActions: BulkAction[] = [
    {
      id: "export",
      label: "Export CSV",
      icon: Download,
      onClick: handleBulkExport,
      disabled: isBulkRunning,
    },
    {
      id: "delete",
      label: "Delete",
      icon: Trash2,
      variant: "destructive",
      onClick: () => setBulkDeleteOpen(true),
      disabled: isBulkRunning,
    },
  ];

  // Selected groups that carry a privileged tier — surfaced prominently in
  // the delete confirmation because removing a T0/T1 group is high-impact.
  const privilegedSelected = useMemo(
    () =>
      deletableSelected.filter(
        (g) => g.parsed.tier === "t0" || g.parsed.tier === "t1"
      ),
    [deletableSelected]
  );

  /** Handle group creation */
  const handleCreate = async (payload: CreateGroupPayload) => {
    setIsCreating(true);
    try {
      await createGroup(payload);
      toast.success(`Group "${payload.displayName}" created.`);
      setCreateOpen(false);
      refetch();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setIsCreating(false);
    }
  };

  const nearLimit = roleAssignableTotalCount >= 400;

  const getRowClassName = useCallback(
    (row: Row<EnrichedGroup>) => {
      const tier = row.original.parsed?.tier;
      return (
        cn(
          tier && `border-l-4 ${TIER_BORDER[tier]}`,
          // Dim while a delete is in flight, matching Devices/Apps
          pendingGroupIds.has(row.original.id) && "opacity-60 transition-opacity"
        ) || undefined
      );
    },
    [pendingGroupIds]
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Groups"
        count={stats.total}
        filteredCount={filteredCount}
        actions={
          <div className="flex items-center gap-2">
            <ExportCsvButton
              rows={filteredRows}
              columns={GROUP_CSV_COLUMNS}
              filenamePrefix="groups"
              disabled={isLoading}
            />
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="mr-1.5 h-4 w-4" />
              Create Group
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={refetch}
              disabled={isLoading || isRefetching}
            >
              <RefreshCw
                className={`mr-2 h-4 w-4 ${isRefetching ? "animate-spin" : ""}`}
              />
              Refresh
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
          title="All Groups"
          value={stats.total}
          subtitle={`${stats.managedCount} managed · ${stats.unmanagedCount} unmanaged`}
          icon={FolderClosed}
        />
        <KpiCard
          title="Ownerless"
          value={stats.ownerlessCount}
          subtitle={
            enrichment.isRunning
              ? `Checked ${stats.enrichedCount}/${stats.total}…`
              : withUnchecked("No accountable owner", stats.ownersUncheckedCount)
          }
          icon={UserX}
        />
        <KpiCard
          title="Empty"
          value={stats.emptyCount}
          subtitle={
            enrichment.isRunning
              ? `Checked ${stats.enrichedCount}/${stats.total}…`
              : withUnchecked("No members", stats.membersUncheckedCount)
          }
          icon={FolderOpen}
        />
        <KpiCard
          title="Role-Assignable"
          value={`${roleAssignableTotalCount} / 500`}
          subtitle={
            nearLimit
              ? "Approaching tenant limit!"
              : `${500 - roleAssignableTotalCount} remaining`
          }
          icon={nearLimit ? AlertTriangle : ShieldAlert}
        />
      </div>

      {/* 500-limit warning */}
      {nearLimit && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          <strong>Role-assignable group quota:</strong> {roleAssignableTotalCount}/500 used.
          The isAssignableToRole property is immutable — plan capacity carefully.
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <DataTableSearch
          placeholder="Search groups…"
          value={globalFilter}
          onChange={setGlobalFilter}
        />

        {/* Managed lens */}
        <Select value={lens} onValueChange={(v) => setLens(v as GroupLens)}>
          <SelectTrigger className="w-40">
            <SelectValue placeholder="All groups" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All groups</SelectItem>
            <SelectItem value="managed">Managed (grp-*)</SelectItem>
            <SelectItem value="unmanaged">Unmanaged</SelectItem>
          </SelectContent>
        </Select>

        {/* Data scope — which group kinds are queried at all. Server-persisted
            (instance-wide), because it is a governance/performance decision,
            not a per-user view preference. */}
        <DropdownMenu>
          {/* Held while the instance's scope is unread: the checkboxes would
              show the shipped defaults, not what this instance chose. */}
          <DisabledReason reason={configHold}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={isSavingScope || isLoading || configHold !== null}
              >
                <Database className="mr-2 h-4 w-4" />
                Data scope
                {excludedScopes.length > 0 && serverConfig.status === "loaded" && (
                  <Badge variant="secondary" className="ml-2 text-xs">
                    {excludedScopes.length}
                  </Badge>
                )}
              </Button>
            </DropdownMenuTrigger>
          </DisabledReason>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuLabel>Which groups to load</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={settings.includeM365Groups}
              onCheckedChange={(v) => handleScopeChange({ includeM365Groups: v })}
              disabled={isSavingScope}
            >
              Microsoft 365 groups
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={settings.includeOnPremSyncedGroups}
              onCheckedChange={(v) =>
                handleScopeChange({ includeOnPremSyncedGroups: v })
              }
              disabled={isSavingScope}
            >
              On-premises synced groups
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              Both are off by default. Each excluded group also saves its
              member and owner lookups, which is what keeps large tenants
              fast. The setting is saved for everyone using this instance.
            </p>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto flex items-center gap-2">
          <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
          {/* One-click select-all over the current filtered result */}
          <SelectAllButton table={table} />
        </div>
      </div>

      {/* Active column filters. Load-bearing, not decoration: every filter now
          lives in a column header, and a filter set on a column that is then
          hidden would otherwise be invisible and unclearable. */}
      <DataTableActiveFilters table={table} />

      {/* Say which kinds are not loaded at all, so a missing group reads as
          a scope setting rather than a bug. */}
      {serverConfig.status === "unreadable" ? (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          This instance&rsquo;s data scope is unknown — its settings could not
          be read. {excludedScopes.length > 0 &&
            `${excludedScopes.join(" and ")} groups are not loaded here, though the instance may include them. `}
          {serverConfig.message}
        </p>
      ) : (
        serverConfig.status === "loaded" && excludedScopes.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {excludedScopes.join(" and ")} group
            {excludedScopes.length === 1 ? " is" : "s are"} not loaded — change
            this under “Data scope”.
          </p>
        )
      )}

      {/* Enrichment progress — the table is usable while counts fill in */}
      {enrichment.isRunning && (
        <p className="text-xs text-muted-foreground">
          <RefreshCw className="mr-1 inline h-3 w-3 animate-spin" />
          Loading member &amp; owner data… {enrichment.done}/{enrichment.total}
        </p>
      )}

      {/* Bulk action bar — appears once one or more groups are selected */}
      <BulkActionsBar
        selectedCount={selectedRows.length}
        totalCount={filteredCount}
        actions={bulkActions}
        onClearSelection={clearSelection}
      />

      {/* Table */}
      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded-md border bg-muted" />
          ))}
        </div>
      ) : (
        <DataTable
          table={table}
          getRowClassName={getRowClassName}
          renderExpandedRow={(row) => (
            <GroupExpandedDetail
              group={row.original}
              onDescriptionUpdated={updateGroupDescription}
            />
          )}
          emptyMessage="No groups found. Adjust the filters, or create your first group to get started."
        />
      )}

      {/* Create Dialog */}
      <CreateGroupDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onConfirm={handleCreate}
        roleAssignableCount={roleAssignableTotalCount}
        isPending={isCreating}
      />

      {/* Bulk delete confirmation — destructive, lists every group with its
          tier so the admin sees the blast radius before confirming. */}
      <Dialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Delete {deletableSelected.length} group
              {deletableSelected.length === 1 ? "" : "s"}?
            </DialogTitle>
            <DialogDescription>
              This permanently deletes the selected security groups via
              Microsoft Graph. Deleted groups are recoverable for 30 days,
              after which every membership and role assignment they carried
              is lost. This cannot be undone from this UI.
            </DialogDescription>
          </DialogHeader>

          {/* Synced groups are silently un-deletable from the cloud — say so
              instead of letting the per-group Graph error explain it later. */}
          {syncedSelected.length > 0 && (
            <div className="rounded-md border border-zinc-300 bg-zinc-50 p-3 text-sm text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/40 dark:text-zinc-300">
              {syncedSelected.length} on-premises synced group
              {syncedSelected.length === 1 ? "" : "s"} will be skipped — synced
              groups cannot be deleted from the cloud.
            </div>
          )}

          {/* Privileged-tier warning — removing a T0/T1 group can break
              access for the control or management plane. */}
          {privilegedSelected.length > 0 && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              <AlertTriangle className="mr-1.5 inline h-4 w-4" />
              <strong>
                {privilegedSelected.length} privileged group
                {privilegedSelected.length === 1 ? "" : "s"} (T0/T1)
              </strong>{" "}
              selected. Deleting these can break control- or
              management-plane access. Review carefully.
            </div>
          )}

          <div className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 p-3 text-xs">
            {deletableSelected.slice(0, 30).map((g) => (
              <div
                key={g.id}
                className="flex items-center justify-between gap-2 py-0.5"
              >
                <span className="truncate font-mono">{g.displayName}</span>
                {g.parsed.tier ? (
                  <Badge className={`${TIER_BADGE[g.parsed.tier]} text-xs`}>
                    {TIER_LABEL_SHORT[g.parsed.tier]}
                  </Badge>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </div>
            ))}
            {deletableSelected.length > 30 && (
              <p className="mt-2 text-muted-foreground">
                …and {deletableSelected.length - 30} more
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setBulkDeleteOpen(false)}
              disabled={isBulkRunning}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={isBulkRunning || deletableSelected.length === 0}
              onClick={runBulkDelete}
            >
              {isBulkRunning
                ? "Deleting…"
                : `Delete ${deletableSelected.length}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Row actions — page-level singletons driven by a target group */}
      <DeleteGroupDialog
        group={deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) handleRowDelete(deleteTarget);
        }}
      />
      <GroupLifecycleActionDialog
        group={notifyTarget}
        onOpenChange={(open) => !open && setNotifyTarget(null)}
        onAction={performDelete}
        onCompleted={refetch}
      />
    </div>
  );
}
