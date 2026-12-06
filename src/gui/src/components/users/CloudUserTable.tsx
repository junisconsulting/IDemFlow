/**
 * Cloud user data table powered by TanStack Table with per-column filtering.
 *
 * Displays all cloud-only accounts (Admin Accounts, Guests, Cloud Members), plus
 * the synced accounts that are admin accounts by their roles (ADR 0027), with:
 *   - Global search across all user-visible fields
 *   - Per-column filters (text, enum, boolean, date-range) via column header popovers
 *   - Active filter chips for quick visibility and removal
 *   - Sortable columns
 *   - Action menus per row (disable, enable, delete, resend invitation)
 *
 * The component interface (props) is unchanged from the original so the parent
 * UsersPage does not need any modifications.
 */

import { useState, useEffect, useMemo, useCallback } from "react";
import { AlertCircle, Users, RefreshCw, Download, Ban, CheckCircle, Trash2 } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ExportCsvButton } from "@/components/data-table/ExportCsvButton";
import { useEntityTable } from "@/hooks/useEntityTable";
import {
  getCloudUserColumns,
  makeCloudUserGlobalFilterFn,
} from "@/components/users/columns";
import type { CloudUserColumnActions } from "@/components/users/columns";
import type { AdminRoles, CloudUser, SponsorInfo } from "@/types/cloudUser";
import { methodsCell, methodsCsvText, type AccountMethods, type MethodsCell } from "@/lib/users/signInMethods";
import { adminReasons, getAccountCategory } from "@/types/cloudUser";
import type { ManagerInfo } from "@/types/adminAccountUser";
import { useAdminAccountSuffixes } from "@/hooks/useNamingConvention";
import { formatDate, getEffectiveLastSignIn } from "@/lib/dateUtils";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";
import type { CsvColumn } from "@/lib/csv-export";
import { getErrorMessage } from "@/lib/errors";
import { userUrlFilters, withDefaultFilters } from "@/lib/listUrlFilters";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSettings } from "@/contexts/SettingsContext";
import { USER_TABS, tabForTypeFilter, userTabCounts } from "@/lib/users/userTabs";
import type { UserTab } from "@/lib/users/userTabs";

/** CSV column definitions for cloud user export.
 *  Factory takes the suffixes and roles so the Category column classifies
 *  as the table does (ADR 0027). */
function buildCsvColumns(
  adminAccountSuffixes: string[] | null,
  roles: AdminRoles,
  methodsOf: ((user: CloudUser) => MethodsCell | null) | null
): CsvColumn<CloudUser>[] {
  return [
  { header: "Display Name", accessor: (u) => u.displayName },
  { header: "UPN", accessor: (u) => u.userPrincipalName },
  {
    header: "Category",
    accessor: (u) => {
      const category = getAccountCategory(u, adminAccountSuffixes, roles);
      return category === "Unknown" ? "(unknown)" : category;
    },
  },
  { header: "Admin Because", accessor: (u) => adminReasons(u, adminAccountSuffixes, roles).join("; ") },
  // Method types only, never values, on the Admin accounts tab only (spec admin-passkey-read, decision 13)
  ...(methodsOf
    ? [{ header: "Sign-in Methods", accessor: (u: CloudUser) => { const cell = methodsOf(u); return cell ? methodsCsvText(cell) : ""; } }]
    : []),
  // A deleted account's sync state is not read (the recycle bin read leaves it out)
  { header: "Synced", accessor: (u) => (u.synced ? "Yes" : u.userStatus === "deleted" ? "(unknown)" : "No") },
  { header: "Status", accessor: (u) => u.userStatus },
  { header: "Account Enabled", accessor: (u) => u.accountEnabled ? "Yes" : "No" },
  { header: "User Type", accessor: (u) => u.userType },
  { header: "Created", accessor: (u) => formatDate(u.createdDateTime) },
  // A live user has no deletion date: blank, not formatDate's "Never".
  { header: "Deleted On", accessor: (u) => (u.deletedDateTime ? formatDate(u.deletedDateTime) : "") },
  {
    header: "Last Sign-In",
    // The effective (interactive or non-interactive) sign-in, as the column shows it
    accessor: (u) => (u.signInActivity === undefined ? "(unknown)" : formatDate(getEffectiveLastSignIn(u.signInActivity))),
  },
  { header: "Mail", accessor: (u) => u.mail },
  { header: "Company", accessor: (u) => u.companyName },
  { header: "Department", accessor: (u) => u.department },
  { header: "Job Title", accessor: (u) => u.jobTitle },
  // Blank = none set; "(unknown)" = not (yet) read
  {
    header: "Manager",
    accessor: (u) => (u.manager === undefined ? "(unknown)" : (u.manager?.displayName ?? "")),
  },
  {
    header: "Sponsor",
    accessor: (u) =>
      u.sponsors === undefined ? "(unknown)" : u.sponsors.map((s) => s.displayName).join("; "),
  },
  { header: "Invitation Status", accessor: (u) => u.externalUserState },
  ];
}

interface CloudUserTableProps {
  users: CloudUser[];
  /** The admin accounts by their roles (ADR 0027) */
  roles: AdminRoles;
  /**
   * The enabled admin accounts' sign-in methods (ADR 0028): by id, a reason
   * when the read failed as a whole, undefined while it runs.
   */
  signInMethods: ReadonlyMap<string, AccountMethods> | { reason: string } | undefined;
  /** Whether the Sign-in methods column shows: on the Admin accounts tab only */
  showSignInMethods: boolean;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onDisable: (userId: string) => Promise<void>;
  onEnable: (userId: string) => Promise<void>;
  onDelete: (userId: string) => Promise<void>;
  onResendInvitation: (email: string) => Promise<void>;
  /** Restore a soft-deleted user from the directory recycle bin */
  onRestore: (userId: string) => Promise<void>;
  /** Open the disable+notification dialog for a user (manager/sponsor mail) */
  onDisableAndNotify: (user: CloudUser) => void;
  /** Open the delete+notification dialog for a user (manager/sponsor mail) */
  onDeleteAndNotify: (user: CloudUser) => void;
  /** Reports the current filtered count to the parent (for the page header badge) */
  onFilteredCountChange?: (count: number) => void;
  /**
   * In-place cache patches called after the manager/sponsor popover mutates
   * a user. Avoids a full refetch of every user + their manager/sponsor.
   */
  onManagerChanged: (userId: string, manager: ManagerInfo | null) => void;
  onSponsorsChanged: (userId: string, update: (prev: SponsorInfo[]) => SponsorInfo[]) => void;
  /** Reports the tab the Type filter matches (null: none) to the parent, for its header actions */
  onActiveTabChange?: (tab: UserTab | null) => void;
}

/** Hidden outside the Admin accounts tab; a constant, so the table's visibility memo holds */
const SIGN_IN_METHODS_HIDDEN = ["signInMethods"];

/** The three bulk changes on the Users list; each asks first (UX rule 4). */
type BulkMode = "disable" | "enable" | "delete";

/** Dialog texts per bulk change; `done` labels the result toast, `verb` its failure. */
const BULK_CONFIRM: Record<BulkMode, { verb: string; done: string; description: string }> = {
  disable: {
    verb: "Disable",
    done: "Disabled",
    description: "The selected accounts can no longer sign in until they are enabled again.",
  },
  enable: {
    verb: "Enable",
    done: "Enabled",
    description: "The selected accounts can sign in again.",
  },
  delete: {
    verb: "Delete",
    done: "Deleted",
    description:
      "The selected accounts move to the deleted users. Restore brings them back within 30 days; after that they are removed for good.",
  },
};

/** Main data table displaying all cloud-only accounts with sorting, filtering, and actions */
export function CloudUserTable({
  users,
  roles,
  signInMethods,
  showSignInMethods,
  isLoading,
  error,
  onRetry,
  onDisable,
  onEnable,
  onDelete,
  onResendInvitation,
  onRestore,
  onDisableAndNotify,
  onDeleteAndNotify,
  onFilteredCountChange,
  onManagerChanged,
  onSponsorsChanged,
  onActiveTabChange,
}: CloudUserTableProps) {
  const adminAccountSuffixes = useAdminAccountSuffixes();
  const { serverConfig } = useSettings();
  /** An admin account's Sign-in methods cell; null for every other account */
  const methodsOf = useCallback(
    (u: CloudUser) =>
      getAccountCategory(u, adminAccountSuffixes, roles) === "Admin Account" ? methodsCell(u, signInMethods) : null,
    [adminAccountSuffixes, roles, signInMethods]
  );
  const csvColumns = useMemo(
    () => buildCsvColumns(adminAccountSuffixes, roles, showSignInMethods ? methodsOf : null),
    [adminAccountSuffixes, roles, methodsOf, showSignInMethods],
  );

  // Which bulk action waits for its confirmation dialog; null = no dialog
  const [bulkConfirm, setBulkConfirm] = useState<BulkMode | null>(null);
  const [isBulkRunning, setIsBulkRunning] = useState(false);

  /** Wrap actions with toast feedback. The action callbacks themselves keep
   *  the cached list in sync (targeted row patch/refresh — no full refetch). */
  const handleAction = useCallback(
    async (action: () => Promise<void>, successMessage: string) => {
      try {
        await action();
        toast.success(successMessage);
      } catch (err) {
        // getErrorMessage, not err.message: the action hooks mostly let the raw
        // GraphApiError through, whose own message is the untranslated Graph
        // code (a refused enable, disable or delete arrives already worded).
        toast.error(getErrorMessage(err));
      }
    },
    []
  );

  /** Memoize column actions so column definitions stay stable across renders */
  const columnActions = useMemo<CloudUserColumnActions>(
    () => ({
      onDisable,
      onEnable,
      onDelete,
      onResendInvitation,
      onRestore,
      onDisableAndNotify,
      onDeleteAndNotify,
      handleAction,
      onManagerChanged,
      onSponsorsChanged,
    }),
    [
      onDisable,
      onEnable,
      onDelete,
      onResendInvitation,
      onRestore,
      onDisableAndNotify,
      onDeleteAndNotify,
      handleAction,
      onManagerChanged,
      onSponsorsChanged,
    ]
  );

  /** Build column definitions with the current action callbacks */
  const columns = useMemo(
    () => getCloudUserColumns(columnActions, adminAccountSuffixes, roles, methodsOf),
    [columnActions, adminAccountSuffixes, roles, methodsOf]
  );

  /** Memoise the global filter so it picks up suffix changes without
   *  rebuilding the whole table instance on every render. */
  const globalFilterFn = useMemo(
    () => makeCloudUserGlobalFilterFn(adminAccountSuffixes, roles),
    [adminAccountSuffixes, roles],
  );

  /** Create the TanStack Table instance with all filtering, sorting, and global search */
  const [searchParams] = useSearchParams();
  const { table, globalFilter, setGlobalFilter, setRowSelection, visibilityStorageKey } =
    useEntityTable({
      data: users,
      columns,
      // Use the user's object id as the stable row id so selection persists
      // across refetches (important for bulk-action flows that refetch after).
      getRowId: (row) => row.id,
      storageName: "cloud-users",
      visibilityDefaults: { sponsor: false },
      hiddenColumns: showSignInMethods ? undefined : SIGN_IN_METHODS_HIDDEN,
      initialSorting: [{ id: "displayName", desc: false }],
      // Read once: useEntityTable takes its initial filters only on mount
      initialColumnFilters: withDefaultFilters(
        [{ id: "userStatus", value: WITHOUT_DELETED }],
        userUrlFilters(searchParams)
      ),
      globalFilterFn,
      // A synced account is managed on-premises: no bulk change from here (ADR 0027)
      selectable: (u) => !u.synced,
    });

  // ── Bulk actions ──────────────────────────────────────────────────
  // Use the FILTERED selected model so bulk actions only ever touch rows the
  // admin can currently see. Selection is keyed by stable row id and is not
  // cleared on filter change, so getSelectedRowModel() (the unfiltered model)
  // would also mutate rows selected under a previous filter and now hidden.
  const selectedRows = table.getFilteredSelectedRowModel().rows;
  const selectedUsers = useMemo(
    () => selectedRows.map((r) => r.original),
    [selectedRows]
  );

  /** Clear the current row selection — used by BulkActionsBar and after bulk actions */
  const clearSelection = useCallback(() => {
    setRowSelection({});
  }, []);

  /** Run a mutation against every selected user, reporting aggregate results */
  const runBulkMutation = useCallback(
    async (mutation: (userId: string) => Promise<void>, mode: BulkMode) => {
      const { verb, done } = BULK_CONFIRM[mode];
      setIsBulkRunning(true);
      let ok = 0;
      let failed = 0;
      // The first failure's reason, so a refusal names its cause instead of only a count
      let reason: string | undefined;
      for (const user of selectedUsers) {
        try {
          await mutation(user.id);
          ok++;
        } catch (err) {
          failed++;
          reason ??= getErrorMessage(err);
        }
      }
      setIsBulkRunning(false);
      if (failed === 0) {
        toast.success(`${done}: ${ok} user${ok === 1 ? "" : "s"}`);
      } else if (ok === 0) {
        toast.error(`${verb} failed for ${failed === 1 ? "the user" : `all ${failed} users`}`, { description: `First failure: ${reason}` });
      } else {
        toast.warning(`${done}: ${ok} succeeded, ${failed} failed`, { description: `First failure: ${reason}` });
      }
      clearSelection();
    },
    [selectedUsers, clearSelection]
  );

  /** Export only the currently selected rows to CSV, in the table's sort order */
  const handleBulkExport = useCallback(() => {
    const rows = table
      .getPrePaginationRowModel()
      .rows.filter((r) => r.getIsSelected())
      .map((r) => r.original);
    const csv = toCsvString(csvColumns, rows);
    downloadCsv(csv, buildCsvFilename("cloud-users-selected"));
    toast.success(`Exported ${rows.length} rows to CSV`);
  }, [table, csvColumns]);

  const bulkActions: BulkAction[] = [
    {
      id: "export",
      label: "Export CSV",
      icon: Download,
      onClick: handleBulkExport,
      disabled: isBulkRunning,
    },
    {
      id: "disable",
      label: "Disable",
      icon: Ban,
      onClick: () => setBulkConfirm("disable"),
      disabled: isBulkRunning,
    },
    {
      id: "enable",
      label: "Enable",
      icon: CheckCircle,
      onClick: () => setBulkConfirm("enable"),
      disabled: isBulkRunning,
    },
    {
      id: "delete",
      label: "Delete",
      icon: Trash2,
      variant: "destructive",
      onClick: () => setBulkConfirm("delete"),
      disabled: isBulkRunning,
    },
  ];

  /** Report filtered row count to the parent so the page header badge stays in sync */
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  useEffect(() => {
    onFilteredCountChange?.(filteredRowCount);
  }, [filteredRowCount, onFilteredCountChange]);

  // ── Tabs: each is a Type filter on this one list (spec dashboard-priorities 3–7) ──
  const categoryColumn = table.getColumn("category");
  const activeTab = tabForTypeFilter(categoryColumn?.getFilterValue());
  useEffect(() => {
    onActiveTabChange?.(activeTab);
    // The Sign-in methods filter belongs to the Admin accounts tab, however the tab is left (decision 42)
    if (activeTab !== "admin") table.getColumn("signInMethods")?.setFilterValue(undefined);
  }, [activeTab, onActiveTabChange, table]);

  const tabCounts = useMemo(
    () =>
      userTabCounts({
        users,
        usersLoading: isLoading,
        usersError: error,
        suffixes: adminAccountSuffixes,
        suffixesError: serverConfig.status === "unreadable" ? serverConfig.message : null,
        roles,
      }),
    [users, isLoading, error, adminAccountSuffixes, serverConfig, roles]
  );

  // A click replaces only the Type filter and never writes the URL; "" highlights no tab
  const tabsBar = (
    <Tabs
      value={activeTab ?? ""}
      onValueChange={(id) => categoryColumn?.setFilterValue(USER_TABS.find((t) => t.id === id)?.types)}
    >
      <TabsList>
        {USER_TABS.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id} title={tabCounts[tab.id].tooltip}>
            {tab.label}
            <span className="text-muted-foreground tabular-nums">{tabCounts[tab.id].text}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );

  // ── Loading skeleton ────────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="space-y-4">
        {tabsBar}
        <Skeleton className="h-10 w-full max-w-sm" />
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Display Name</TableHead>
                <TableHead>UPN</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Admin because</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last Sign-In</TableHead>
                <TableHead>Manager</TableHead>
                <TableHead>Sponsor</TableHead>
                <TableHead className="w-[50px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell><Skeleton className="h-4 w-36" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-48" /></TableCell>
                  <TableCell><Skeleton className="h-6 w-20" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                  <TableCell><Skeleton className="h-6 w-18" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                  <TableCell><Skeleton className="h-8 w-8" /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    );
  }

  // ── Error state ─────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="space-y-4">
        {tabsBar}
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <AlertCircle className="mb-4 h-12 w-12 text-destructive" />
          <h3 className="mb-2 text-lg font-semibold">Failed to load users</h3>
          <p className="mb-4 max-w-md text-sm text-muted-foreground">{error}</p>
          <Button variant="outline" onClick={onRetry}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Retry
          </Button>
        </div>
      </div>
    );
  }

  // ── Empty state (no users in tenant at all) ─────────────────────────────
  if (users.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <Users className="mb-4 h-12 w-12 text-muted-foreground" />
        <h3 className="mb-2 text-lg font-semibold">No cloud-only users found</h3>
        <p className="text-sm text-muted-foreground">
          There are no cloud-only accounts in the tenant.
        </p>
      </div>
    );
  }

  // ── Normal data view ────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {tabsBar}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <DataTableSearch
          value={globalFilter}
          onChange={setGlobalFilter}
          placeholder="Search all fields..."
        />
        <div className="flex items-center gap-2 sm:ml-auto">
          <SelectAllButton table={table} />
          <DataTableColumnVisibility table={table} storageKey={visibilityStorageKey} />
          <ExportCsvButton
            // Sorted AND filtered, so the file matches the table's order.
            rows={table.getPrePaginationRowModel().rows.map((r) => r.original)}
            columns={csvColumns}
            filenamePrefix="cloud-users"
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

      <DataTable
        table={table}
        emptyMessage={deletedHiddenMessage(table.getColumn("userStatus")?.getFilterValue())}
      />

      {/* Bulk confirmation: every bulk change waits for an explicit click (UX rule 4) */}
      {bulkConfirm && (
        <Dialog open onOpenChange={(open) => !open && setBulkConfirm(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {BULK_CONFIRM[bulkConfirm].verb} {selectedRows.length} user{selectedRows.length === 1 ? "" : "s"}?
              </DialogTitle>
              <DialogDescription>{BULK_CONFIRM[bulkConfirm].description}</DialogDescription>
            </DialogHeader>
            <div className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 p-3 text-xs">
              {selectedUsers.slice(0, 20).map((u) => (
                <div key={u.id} className="flex items-center justify-between py-0.5">
                  <span className="font-medium">{u.displayName}</span>
                  <span className="text-muted-foreground">{u.userPrincipalName}</span>
                </div>
              ))}
              {selectedUsers.length > 20 && (
                <p className="mt-2 text-muted-foreground">
                  ...and {selectedUsers.length - 20} more
                </p>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setBulkConfirm(null)}>
                Cancel
              </Button>
              <Button
                variant={bulkConfirm === "enable" ? "default" : "destructive"}
                disabled={isBulkRunning}
                onClick={async () => {
                  const mode = bulkConfirm;
                  setBulkConfirm(null);
                  const mutation = { disable: onDisable, enable: onEnable, delete: onDelete }[mode];
                  await runBulkMutation(mutation, mode);
                }}
              >
                {BULK_CONFIRM[bulkConfirm].verb} {selectedRows.length}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
