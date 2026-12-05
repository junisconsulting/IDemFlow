import { useCallback, useState } from "react";
import { RefreshCw } from "lucide-react";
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
import { useUserActions } from "@/hooks/useUserActions";
import type { CloudUser } from "@/types/cloudUser";
import type { UserTab } from "@/lib/users/userTabs";

/**
 * Users page showing all cloud-only (non-on-premises synced) accounts.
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
  const [filteredCount, setFilteredCount] = useState<number | undefined>(
    undefined
  );
  // null: the Type filter matches no tab, which offers the actions of All
  const [activeTab, setActiveTab] = useState<UserTab | null>(null);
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
        title="Cloud-Only Users"
        count={isLoading ? undefined : users.length}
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
              onClick={refetch}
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
      <CloudUserTable
        users={users}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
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
