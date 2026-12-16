import { useCallback, useMemo, useState } from "react";
import { RefreshCw, Plus } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AppRegistrationTable } from "@/components/apps/AppRegistrationTable";
import { ApiDiagnosticsPanel } from "@/components/apps/ApiDiagnosticsPanel";
import { DataAge } from "@/components/shared/DataAge";
import { CreateAppRegistrationDialog } from "@/components/apps/CreateAppRegistrationDialog";
import { AppCreatedSuccessDialog } from "@/components/apps/AppCreatedSuccessDialog";
import {
  AppLifecycleActionDialog,
  type AppLifecycleMode,
} from "@/components/apps/AppLifecycleActionDialog";
import { ApiPermissionsSheet } from "@/components/apps/ApiPermissionsSheet";
import type { ApiPermissionTarget } from "@/hooks/useAppApiPermissions";
import { useAppRegistrations } from "@/hooks/useAppRegistrations";
import { useCreateAppRegistration } from "@/hooks/useCreateAppRegistration";
import type { CreateAppRegistrationInput, CreateAppRegistrationResult } from "@/hooks/useCreateAppRegistration";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { APP_WRITE_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { useSettings } from "@/contexts/SettingsContext";
import type { AppActionCallbacks } from "@/components/apps/columns";
import type { AppRegistration } from "@/types/appRegistration";

/** Page listing all App Registrations (application objects) with configured permissions, owners, and credential status */
export function AppRegistrationsPage() {
  const {
    apps,
    diagnostics,
    isLoading,
    isRefetching,
    activityLoading,
    error,
    dataUpdatedAt,
    refetch,
    addAppById,
    updateAppOwners,
    updateAppServiceManagementReference,
    updateAppStatus,
    reloadGrants,
  } = useAppRegistrations();
  const [filteredCount, setFilteredCount] = useState<number | undefined>(undefined);
  const graphFetch = useGraphFetch();
  const { createAppRegistration } = useCreateAppRegistration();

  // Create dialog state
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // Success dialog state
  const [successDialogOpen, setSuccessDialogOpen] = useState(false);
  const [createdResult, setCreatedResult] = useState<CreateAppRegistrationResult | null>(null);

  // Lifecycle + notification dialog state — a non-null `app` opens the dialog.
  // mode decides which Graph action runs and which email template is used.
  const [lifecycleDialogApp, setLifecycleDialogApp] =
    useState<AppRegistration | null>(null);
  const [lifecycleDialogMode, setLifecycleDialogMode] =
    useState<AppLifecycleMode>("disable");

  // "Disable App" waits for this confirmation. The target outlives `open`, so the
  // title keeps the app's name while the dialog fades out.
  const [disableTarget, setDisableTarget] = useState<AppRegistration | null>(null);
  const [disableOpen, setDisableOpen] = useState(false);
  const confirmDisable = useCallback((app: AppRegistration) => {
    setDisableTarget(app);
    setDisableOpen(true);
  }, []);

  // API permissions sheet — a non-null target opens it.
  const [permissionsTarget, setPermissionsTarget] =
    useState<ApiPermissionTarget | null>(null);

  // Row-level pending state — IDs of apps whose lifecycle action is currently
  // in flight. Drives the row spinner + disabled dropdown in the table so
  // admins get immediate visual feedback on click, bridging the 2-10s gap
  // before Graph's beta endpoint reports the new status. Stored as a Set
  // wrapped in plain state so React's reference equality triggers a re-render
  // on every change.
  const [pendingAppIds, setPendingAppIds] = useState<Set<string>>(new Set());

  const markPending = useCallback((appObjectId: string) => {
    setPendingAppIds((prev) => {
      const next = new Set(prev);
      next.add(appObjectId);
      return next;
    });
  }, []);
  const clearPending = useCallback((appObjectId: string) => {
    setPendingAppIds((prev) => {
      if (!prev.has(appObjectId)) return prev;
      const next = new Set(prev);
      next.delete(appObjectId);
      return next;
    });
  }, []);

  const handleFilteredCountChange = useCallback((count: number) => {
    setFilteredCount(count);
  }, []);

  /** Handle new App Registration creation */
  const handleCreateApp = useCallback(async (input: CreateAppRegistrationInput) => {
    setIsCreating(true);
    try {
      const result = await createAppRegistration(input);
      setCreateDialogOpen(false);
      setCreatedResult(result);
      setSuccessDialogOpen(true);
      toast.success(`App Registration "${result.displayName}" created. Owner notification sent.`);
      if (result.servicePrincipalError) {
        toast.warning(`The Enterprise App (service principal) for "${result.displayName}" could not be created: ${result.servicePrincipalError} Create it in the Microsoft Entra admin center: App Registration → Overview → "Create Service Principal".`);
      }
      // Targeted refresh: pull only the new app into the cached list. If
      // that read fails (rare replication lag), fall back to a full reload.
      addAppById(result.objectId, result.servicePrincipalId).catch(() => refetch());
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setIsCreating(false);
    }
  }, [createAppRegistration, addAppById, refetch]);

  /**
   * Core disable Graph call with optimistic UI update.
   *
   * Flips the cached `registrationStatus` to "disabled" BEFORE the Graph
   * PATCH fires so the admin sees the new badge within one frame instead
   * of waiting up to 10s for Graph's eventually-consistent beta endpoint.
   * If the PATCH fails, the previous status is restored and the error is
   * rethrown so the caller (row action or AppLifecycleActionDialog) can
   * decide how to surface it.
   *
   * No automatic refetch on success — the optimistic state is authoritative
   * until the admin clicks Refresh, because refetching right now would
   * return stale Graph data and visually revert the update.
   */
  const performDisable = useCallback(async (app: AppRegistration) => {
    const previous = updateAppStatus(app.id, "disabled");
    try {
      await graphFetch(
        `https://graph.microsoft.com/beta/applications/${app.id}`,
        {
          method: "PATCH",
          scopes: APP_WRITE_SCOPES,
          body: JSON.stringify({ isDisabled: true }),
        }
      );
    } catch (err) {
      // Rollback — put the row back in whatever state it was before.
      if (previous) updateAppStatus(app.id, previous);
      throw err;
    }
  }, [graphFetch, updateAppStatus]);

  /** Disable an app registration by setting isDisabled=true on the application object (beta API) */
  const handleDisable = useCallback(async (app: AppRegistration) => {
    markPending(app.id);
    try {
      await performDisable(app);
      toast.success(`"${app.displayName}" has been disabled.`);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      clearPending(app.id);
    }
  }, [performDisable, markPending, clearPending]);

  /** Enable an app registration by setting isDisabled=false on the application object (beta API) */
  const handleEnable = useCallback(async (app: AppRegistration) => {
    markPending(app.id);
    const previous = updateAppStatus(app.id, "enabled");
    try {
      await graphFetch(
        `https://graph.microsoft.com/beta/applications/${app.id}`,
        {
          method: "PATCH",
          scopes: APP_WRITE_SCOPES,
          body: JSON.stringify({ isDisabled: false }),
        }
      );
      toast.success(`"${app.displayName}" has been enabled.`);
    } catch (err) {
      if (previous) updateAppStatus(app.id, previous);
      toast.error(getErrorMessage(err));
    } finally {
      clearPending(app.id);
    }
  }, [graphFetch, updateAppStatus, markPending, clearPending]);

  /**
   * Core delete Graph call with optimistic UI update. Same pattern as
   * performDisable — flip to "deleted" immediately, Graph DELETE in the
   * background, rollback on failure. No confirm() prompt here so the
   * dialog-driven delete+notify flow doesn't double-confirm.
   */
  const performDelete = useCallback(async (app: AppRegistration) => {
    const previous = updateAppStatus(app.id, "deleted");
    try {
      await graphFetch(`/applications/${app.id}`, {
        method: "DELETE",
        scopes: APP_WRITE_SCOPES,
      });
      reloadGrants();
    } catch (err) {
      if (previous) updateAppStatus(app.id, previous);
      throw err;
    }
  }, [graphFetch, updateAppStatus, reloadGrants]);

  /** Soft-delete an app registration */
  const handleDelete = useCallback(async (app: AppRegistration) => {
    if (!confirm(`Are you sure you want to delete "${app.displayName}"? The app will be moved to the recycle bin for 30 days before permanent deletion.`)) {
      return;
    }
    markPending(app.id);
    try {
      await performDelete(app);
      toast.success(`"${app.displayName}" has been deleted (recoverable for 30 days).`);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      clearPending(app.id);
    }
  }, [performDelete, markPending, clearPending]);

  /** Open the lifecycle dialog in disable+notify mode */
  const handleDisableAndNotify = useCallback((app: AppRegistration) => {
    setLifecycleDialogMode("disable");
    setLifecycleDialogApp(app);
  }, []);

  /** Open the lifecycle dialog in delete+notify mode */
  const handleDeleteAndNotify = useCallback((app: AppRegistration) => {
    setLifecycleDialogMode("delete");
    setLifecycleDialogApp(app);
  }, []);

  /** Restore a soft-deleted app registration from the recycle bin */
  const handleRestore = useCallback(async (app: AppRegistration) => {
    markPending(app.id);
    const previous = updateAppStatus(app.id, "enabled");
    try {
      await graphFetch(`/directory/deletedItems/${app.id}/restore`, {
        method: "POST",
        scopes: APP_WRITE_SCOPES,
      });
      reloadGrants();
      toast.success(`"${app.displayName}" has been restored.`);
    } catch (err) {
      if (previous) updateAppStatus(app.id, previous);
      toast.error(getErrorMessage(err));
    } finally {
      clearPending(app.id);
    }
  }, [graphFetch, updateAppStatus, reloadGrants, markPending, clearPending]);

  /** Open the API permissions sheet for one app registration */
  const handleManagePermissions = useCallback((app: AppRegistration) => {
    setPermissionsTarget({
      kind: "application",
      objectId: app.id,
      appId: app.appId,
      displayName: app.displayName,
    });
  }, []);

  // IDemFlow's own apps (lower-cased by the backend); null until the settings are read, which blocks disable and delete everywhere.
  const { settings, configHold } = useSettings();
  const ownAppIds = useMemo(
    () => (settings.ownAppIds ? new Set(settings.ownAppIds) : null),
    [settings.ownAppIds],
  );

  const actions: AppActionCallbacks = useMemo(() => ({
    onDisable: confirmDisable,
    onEnable: handleEnable,
    onDelete: handleDelete,
    onRestore: handleRestore,
    onDisableAndNotify: handleDisableAndNotify,
    onDeleteAndNotify: handleDeleteAndNotify,
    onManagePermissions: handleManagePermissions,
    ownAppIds,
    configHold,
  }), [
    confirmDisable,
    handleEnable,
    handleDelete,
    handleRestore,
    handleDisableAndNotify,
    handleDeleteAndNotify,
    handleManagePermissions,
    ownAppIds,
    configHold,
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="App Registrations"
        count={isLoading ? undefined : apps.length}
        filteredCount={filteredCount}
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => setCreateDialogOpen(true)}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              New App Registration
            </Button>
            <DataAge updatedAt={dataUpdatedAt} />
            <Button
              variant="outline"
              size="sm"
              onClick={refetch}
              disabled={isLoading || isRefetching}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${isRefetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        }
      />
      {/* SP state + sign-in activity load after the list — the table is usable
          meanwhile. Their diagnostics only mean something once they landed. */}
      {!isLoading && activityLoading && (
        <p className="text-xs text-muted-foreground">
          <RefreshCw className="mr-1 inline h-3 w-3 animate-spin" />
          Loading sign-in activity…
        </p>
      )}
      {!isLoading && !activityLoading && <ApiDiagnosticsPanel diagnostics={diagnostics} />}
      <AppRegistrationTable
        apps={apps}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        onOwnersUpdated={updateAppOwners}
        onServiceManagementReferenceUpdated={updateAppServiceManagementReference}
        onFilteredCountChange={handleFilteredCountChange}
        activityDiagnostics={diagnostics}
        actions={actions}
        pendingAppIds={pendingAppIds}
      />

      {/* Create App Registration Dialog */}
      <CreateAppRegistrationDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onConfirm={handleCreateApp}
        isPending={isCreating}
      />

      {/* Success Dialog — shown after creation with app details and portal link */}
      {createdResult && (
        <AppCreatedSuccessDialog
          open={successDialogOpen}
          onOpenChange={setSuccessDialogOpen}
          result={createdResult}
        />
      )}

      {/* Disable/Delete + notification dialog — shared confirmation + grace
          period picker for both manual lifecycle actions. performDisable /
          performDelete apply an optimistic status update before the Graph
          call so the row badge reacts instantly; no explicit refetch is
          required on completion. */}
      <AppLifecycleActionDialog
        // The LIVE row, not the click-time snapshot: sign-in activity may land
        // while the dialog is open, and the mail states when the app was used.
        app={
          lifecycleDialogApp &&
          (apps.find((a) => a.id === lifecycleDialogApp.id) ?? lifecycleDialogApp)
        }
        mode={lifecycleDialogMode}
        onOpenChange={(open) => {
          if (!open) setLifecycleDialogApp(null);
        }}
        onAction={lifecycleDialogMode === "delete" ? performDelete : performDisable}
      />

      {/* Disable without notification: confirmed like every other disable */}
      <AlertDialog open={disableOpen} onOpenChange={setDisableOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable "{disableTarget?.displayName}"?</AlertDialogTitle>
            <AlertDialogDescription>
              Microsoft Entra issues no new tokens for this app, in this tenant and in every other tenant that uses
              it. Tokens already issued keep working until they expire. Enable brings it back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (disableTarget) void handleDisable(disableTarget);
              }}
            >
              Disable
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* API permissions — declared vs granted for one app registration.
          A change reloads the list and the grants read: the Permissions
          column comes from requiredResourceAccess and the Tier column from
          the grants, so leaving them stale would show no T0 badge on an app
          that was just granted a T0 permission. shortcut: full refetch, not a targeted patch — permission
          changes are a deliberate, rare action behind a confirmation.
          addAppById would now also fit (sign-in activity is merged in
          separately, so it no longer blanks Last Usage); switch to it if the
          full reload is ever felt. */}
      <ApiPermissionsSheet
        target={permissionsTarget}
        onOpenChange={(open) => {
          if (!open) setPermissionsTarget(null);
        }}
        onChanged={refetch}
      />
    </div>
  );
}
