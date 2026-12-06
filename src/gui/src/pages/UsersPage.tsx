import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info, RefreshCw } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { CloudUserTable } from "@/components/users/CloudUserTable";
import {
  UserLifecycleActionDialog,
  type UserLifecycleMode,
} from "@/components/users/UserLifecycleActionDialog";
import { AdminAccountCreateDialog } from "@/components/admin-accounts/AdminAccountCreateDialog";
import { BulkAdminAccountDialog } from "@/components/admin-accounts/BulkAdminAccountDialog";
import { InviteGuestDialog } from "@/components/users/InviteGuestDialog";
import { DataAge } from "@/components/shared/DataAge";
import { useCloudUsers } from "@/hooks/useCloudUsers";
import { useAdminAccounts } from "@/hooks/useAdminAccounts";
import { useUserActions } from "@/hooks/useUserActions";
import { CONSENT_NEEDED, useAdminSignInMethods } from "@/hooks/useAdminSignInMethods";
import { useAdminAccountSuffixes } from "@/hooks/useNamingConvention";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { enabledAdminIds } from "@/lib/users/adminRoles";
import { SIGN_IN_METHOD_ROLES } from "@/lib/users/signInMethods";
import type { CloudUser } from "@/types/cloudUser";
import type { UserTab } from "@/lib/users/userTabs";

/**
 * Users page showing all cloud-only (non-on-premises synced) accounts, plus
 * the synced accounts that are admin accounts by their T0/T1 roles (ADR 0027).
 * Its tabs (All, Members, Guests, Admin accounts) are Type filters on the
 * one list; the header offers only the create actions that fit the active tab.
 */
export function UsersPage() {
  const {
    users,
    isLoading,
    isRefetching,
    error,
    dataUpdatedAt,
    enrichment,
    refetch,
    updateUserManager,
    updateUserSponsors,
    updateUserStatus,
    refreshUsers,
  } = useCloudUsers();
  const { setUserEnabled, deleteUser, resendInvitation, restoreUser } =
    useUserActions();
  // Not while the list loads or failed: every holder would count as missing then
  const { roles, refetch: refetchRoles } = useAdminAccounts(isLoading || error ? undefined : users);
  // The role holders the cloud-only list leaves out (synced) join it read-only
  const rows = useMemo(
    () => (roles.state === "ok" && roles.extraUsers.length > 0 ? [...users, ...roles.extraUsers] : users),
    [users, roles]
  );
  // null: the Type filter matches no tab, which offers the actions of All
  const [activeTab, setActiveTab] = useState<UserTab | null>(null);
  const adminAccountSuffixes = useAdminAccountSuffixes();
  // The enabled admin accounts' sign-in methods, read only on the Admin accounts
  // tab (ADR 0028, decision 42) and only once the list, naming and roles are in
  const adminIds = useMemo(
    () =>
      activeTab === "admin" && !isLoading && !error && adminAccountSuffixes && roles.state !== "loading"
        ? enabledAdminIds(users, adminAccountSuffixes, roles)
        : undefined,
    [activeTab, isLoading, error, users, adminAccountSuffixes, roles]
  );
  // Read silently; the notice's button asks for consent (decision 17)
  const methods = useAdminSignInMethods(adminIds);
  const failure = methods.status === "refused" ? `Needs ${methods.needs}.` : methods.status === "failed" ? methods.reason : undefined;
  const byId = methods.status === "ok" ? methods.byId : undefined;
  // Memoised, so the table's columns are not rebuilt on every render
  const signInMethods = useMemo(() => byId ?? (failure ? { reason: failure } : undefined), [byId, failure]);
  const refusedCount =
    methods.status === "ok" ? [...methods.byId.values()].filter((m) => m.state === "unknown" && m.refused).length : 0;
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();
  /** Refresh re-reads the list, the synced admin accounts and the sign-in methods (decision 45); the roles keep their 5-minute cache */
  const refreshAll = useCallback(() => {
    refetch();
    refetchRoles();
    void queryClient.invalidateQueries({ queryKey: ["adminSignInMethods", tenantKey] });
  }, [refetch, refetchRoles, queryClient, tenantKey]);
  const [filteredCount, setFilteredCount] = useState<number | undefined>(
    undefined
  );
  const showCreate = activeTab !== "guests" && activeTab !== "members";
  const showInvite = activeTab !== "admin" && activeTab !== "members";

  // ── Targeted cache maintenance after IDemFlow's own mutations ──────────
  // The user list loads once per session; after an action we patch or
  // re-read only the affected rows instead of re-querying the whole tenant.

  /** Refresh specific rows; if the targeted read fails, fall back to a full reload */
  const refreshOrReload = useCallback(
    (userIds: string[]) => {
      refreshUsers(userIds).catch(() => refetch());
    },
    [refreshUsers, refetch]
  );

  // Disable/enable/delete have a known outcome — patch the row locally
  // (re-reading immediately can return stale Graph data). Restore is
  // re-read from Graph because the restored account's enabled state isn't
  // knowable from the id alone.
  const disableAndPatch = useCallback(
    async (userId: string) => {
      await setUserEnabled(userId, false);
      updateUserStatus(userId, "disabled");
    },
    [setUserEnabled, updateUserStatus]
  );
  const enableAndPatch = useCallback(
    async (userId: string) => {
      await setUserEnabled(userId, true);
      updateUserStatus(userId, "enabled");
    },
    [setUserEnabled, updateUserStatus]
  );
  const deleteAndPatch = useCallback(
    async (userId: string) => {
      await deleteUser(userId);
      updateUserStatus(userId, "deleted");
    },
    [deleteUser, updateUserStatus]
  );
  const restoreAndRefresh = useCallback(
    async (userId: string) => {
      await restoreUser(userId);
      refreshOrReload([userId]);
    },
    [restoreUser, refreshOrReload]
  );

  // Lifecycle + notification dialog state — a non-null `user` opens the
  // dialog. `mode` decides which Graph action runs (disable vs delete) and
  // which email template the backend selects. Mirrors the App Registrations
  // lifecycle dialog.
  const [lifecycleDialogUser, setLifecycleDialogUser] =
    useState<CloudUser | null>(null);
  const [lifecycleDialogMode, setLifecycleDialogMode] =
    useState<UserLifecycleMode>("disable");

  const handleFilteredCountChange = useCallback((count: number) => {
    setFilteredCount(count);
  }, []);

  /** Open the lifecycle dialog in disable+notify mode */
  const handleDisableAndNotify = useCallback((user: CloudUser) => {
    setLifecycleDialogMode("disable");
    setLifecycleDialogUser(user);
  }, []);

  /** Open the lifecycle dialog in delete+notify mode */
  const handleDeleteAndNotify = useCallback((user: CloudUser) => {
    setLifecycleDialogMode("delete");
    setLifecycleDialogUser(user);
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users"
        count={isLoading ? undefined : rows.length}
        filteredCount={filteredCount}
        actions={
          <>
            {showCreate && (
              <>
                <AdminAccountCreateDialog
                  onCreated={(userId) => refreshOrReload([userId])}
                />
                <BulkAdminAccountDialog
                  onCreated={(userIds) => refreshOrReload(userIds)}
                />
              </>
            )}
            {showInvite && (
              <InviteGuestDialog
                onInvited={(invitedUserId) =>
                  invitedUserId ? refreshOrReload([invitedUserId]) : refetch()
                }
              />
            )}
            <DataAge updatedAt={dataUpdatedAt} />
            <Button
              variant="outline"
              size="sm"
              onClick={refreshAll}
              disabled={isLoading || isRefetching}
            >
              <RefreshCw
                className={`mr-2 h-4 w-4 ${isRefetching ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </>
        }
      />
      {/* Manager/sponsor progress — the table is usable while they fill in */}
      {enrichment.isRunning && (
        <p className="text-xs text-muted-foreground">
          <RefreshCw className="mr-1 inline h-3 w-3 animate-spin" />
          Loading managers &amp; sponsors… {enrichment.done}/{enrichment.total}
        </p>
      )}
      {/* Admin accounts by role (ADR 0027): what could not be read, and the P2 limit */}
      {roles.state === "failed" && (
        <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            Who holds a T0 or T1 role could not be read, so only accounts with the admin name suffix count as admin accounts: {roles.reason}
          </AlertDescription>
        </Alert>
      )}
      {roles.state === "ok" && roles.gaps.length > 0 && (
        <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            <p>Some accounts with T0 or T1 roles may be missing from the admin accounts:</p>
            <ul className="list-disc pl-4">
              {roles.gaps.map((gap, i) => (
                <li key={i}>{gap}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {roles.state === "ok" && roles.activeOnly && (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertDescription>
            This tenant has no Microsoft Entra ID P2, so eligible role assignments do not exist: admin accounts by role come from active assignments only.
          </AlertDescription>
        </Alert>
      )}
      {/* Sign-in methods of admin accounts (decisions 16, 45) */}
      {activeTab === "admin" && (methods.status === "refused" || refusedCount > 0) && (
        <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {methods.status === "refused"
              ? `Sign-in methods need ${methods.needs}.`
              : `Sign-in methods of ${refusedCount} admin account${refusedCount === 1 ? "" : "s"} could not be read: they need ${SIGN_IN_METHOD_ROLES}.`}
            {methods.status === "refused" && methods.needs === CONSENT_NEEDED && (
              <Button variant="outline" size="sm" className="ml-2" onClick={methods.retryWithSignIn}>
                Grant permission
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      <CloudUserTable
        users={rows}
        roles={roles}
        signInMethods={signInMethods}
        showSignInMethods={activeTab === "admin"}
        isLoading={isLoading}
        error={error}
        onRetry={refreshAll}
        onDisable={disableAndPatch}
        onEnable={enableAndPatch}
        onDelete={deleteAndPatch}
        onResendInvitation={resendInvitation}
        onRestore={restoreAndRefresh}
        onDisableAndNotify={handleDisableAndNotify}
        onDeleteAndNotify={handleDeleteAndNotify}
        onFilteredCountChange={handleFilteredCountChange}
        onActiveTabChange={setActiveTab}
        onManagerChanged={updateUserManager}
        onSponsorsChanged={updateUserSponsors}
      />

      {/* Disable/Delete + notification dialog — shared confirmation + grace
          period picker for both manual lifecycle actions. The Graph action
          runs first (and patches the cached row itself), then the
          manager/sponsor notification. */}
      <UserLifecycleActionDialog
        // The live row, so a manager/sponsor that lands while the dialog is
        // open reaches the recipient list
        user={
          lifecycleDialogUser &&
          (users.find((u) => u.id === lifecycleDialogUser.id) ?? lifecycleDialogUser)
        }
        mode={lifecycleDialogMode}
        onOpenChange={(open) => {
          if (!open) setLifecycleDialogUser(null);
        }}
        onAction={
          lifecycleDialogMode === "delete" ? deleteAndPatch : disableAndPatch
        }
      />
    </div>
  );
}
