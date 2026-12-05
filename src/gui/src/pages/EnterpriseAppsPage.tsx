import { useCallback, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { EnterpriseAppTable } from "@/components/enterprise/EnterpriseAppTable";
import { ApiDiagnosticsPanel } from "@/components/apps/ApiDiagnosticsPanel";
import { DataAge } from "@/components/shared/DataAge";
import { ApiPermissionsSheet } from "@/components/apps/ApiPermissionsSheet";
import type { ApiPermissionTarget } from "@/hooks/useAppApiPermissions";
import type { EnterpriseAppActionCallbacks } from "@/components/enterprise/columns";
import type { EnterpriseApp } from "@/types/enterpriseApp";
import { useEnterpriseApps } from "@/hooks/useEnterpriseApps";
import type { AppType } from "@/lib/apps/appType";
import type { EnterpriseAppAction } from "@/lib/apps/enterpriseAppActions";
import { useEnterpriseAppActions, type EnterpriseAppWrite } from "@/hooks/useEnterpriseAppActions";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { ACTION_TEXT, EnterpriseAppActionDialog } from "@/components/enterprise/EnterpriseAppActionDialog";
import { EnterpriseAppDeleteNotifyDialog } from "@/components/enterprise/EnterpriseAppDeleteNotifyDialog";
import { getErrorMessage } from "@/lib/errors";
import { useSettings } from "@/contexts/SettingsContext";

/** Page listing Enterprise Applications (service principals) of the selected types, with permissions, sign-in activity, and credential status */
export function EnterpriseAppsPage() {
  // Third-party apps by default: the ones that came in from other tenants,
  // and the fast read in a large tenant (ADR 0006). Not persisted.
  const [selection, setSelection] = useState<AppType[]>(["thirdParty"]);
  const {
    apps,
    typeStates,
    diagnostics,
    isLoading,
    isFetching,
    activityLoading,
    dataUpdatedAt,
    refetch,
    updateApp,
    updateAppOwners,
  } = useEnterpriseApps(selection);
  const { perform, pendingAppIds } = useEnterpriseAppActions(updateApp);
  const isIdemflowAdmin = useIsIdemflowAdmin();
  const [filteredCount, setFilteredCount] = useState<number | undefined>(undefined);
  const countKnown = !isFetching && typeStates.every((t) => t.hasData);

  const handleFilteredCountChange = useCallback((count: number) => {
    setFilteredCount(count);
  }, []);

  // API permissions sheet — a non-null target opens it.
  const [permissionsTarget, setPermissionsTarget] =
    useState<ApiPermissionTarget | null>(null);

  /** Open the API permissions sheet for one service principal */
  const handleManagePermissions = useCallback((app: EnterpriseApp) => {
    setPermissionsTarget({
      kind: "servicePrincipal",
      objectId: app.id,
      appId: app.appId,
      displayName: app.displayName,
      servicePrincipalType: app.servicePrincipalType,
    });
  }, []);

  // Row action dialog — a non-null target opens the one for its action.
  const [actionTarget, setActionTarget] = useState<{
    app: EnterpriseApp;
    action: EnterpriseAppAction;
  } | null>(null);

  /** Run a confirmed write in the background; the row shows the spinner and the result. */
  const handleConfirm = useCallback(
    (app: EnterpriseApp, action: EnterpriseAppWrite) => {
      perform(app, action).then(
        () => toast.success(`"${app.displayName}" ${ACTION_TEXT[action].done}.`),
        (err) => toast.error(`"${app.displayName}": ${getErrorMessage(err)}`),
      );
    },
    [perform],
  );

  // IDemFlow's own apps (lower-cased by the backend); null until the settings are read, which blocks disable and delete everywhere.
  const { settings, configHold } = useSettings();
  const ownAppIds = useMemo(
    () => (settings.ownAppIds ? new Set(settings.ownAppIds) : null),
    [settings.ownAppIds],
  );

  const actions: EnterpriseAppActionCallbacks = useMemo(
    () => ({
      onManagePermissions: handleManagePermissions,
      onAction: (app, action) => setActionTarget({ app, action }),
      isIdemflowAdmin,
      ownAppIds,
      configHold,
    }),
    [handleManagePermissions, isIdemflowAdmin, ownAppIds, configHold],
  );
  const closeActionDialog = (open: boolean) => {
    if (!open) setActionTarget(null);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Enterprise Applications"
        // No count while a selected type is loading or failed without rows:
        // it would pass a part for the whole.
        count={countKnown ? apps.length : undefined}
        filteredCount={countKnown ? filteredCount : undefined}
        actions={
          <>
            <DataAge updatedAt={dataUpdatedAt} />
            <Button
              variant="outline"
              size="sm"
              onClick={refetch}
              disabled={isFetching}
            >
              <RefreshCw
                className={`mr-2 h-4 w-4 ${isFetching && !isLoading ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </>
        }
      />
      {/* Sign-in activity loads after the list — the table is usable meanwhile.
          Its diagnostics only mean something once it has landed. */}
      {apps.length > 0 && activityLoading && (
        <p className="text-xs text-muted-foreground">
          <RefreshCw className="mr-1 inline h-3 w-3 animate-spin" />
          Loading sign-in activity…
        </p>
      )}
      {apps.length > 0 && !activityLoading && <ApiDiagnosticsPanel diagnostics={diagnostics} />}
      <EnterpriseAppTable
        apps={apps}
        isLoading={isLoading}
        typeStates={typeStates}
        selection={selection}
        onSelectionChange={setSelection}
        onOwnersUpdated={updateAppOwners}
        onFilteredCountChange={handleFilteredCountChange}
        activityDiagnostics={diagnostics}
        actions={actions}
        pendingAppIds={pendingAppIds}
      />

      {/* Row action confirmations — page-level singletons (RowActionsMenu rule). */}
      <EnterpriseAppActionDialog
        key={actionTarget ? `${actionTarget.app.id}:${actionTarget.action}` : "none"}
        target={
          actionTarget && actionTarget.action !== "deleteAndNotify"
            ? { app: actionTarget.app, action: actionTarget.action }
            : null
        }
        onOpenChange={closeActionDialog}
        onConfirm={handleConfirm}
      />
      <EnterpriseAppDeleteNotifyDialog
        app={actionTarget?.action === "deleteAndNotify" ? actionTarget.app : null}
        onOpenChange={closeActionDialog}
        onDelete={(app) => perform(app, "delete")}
      />

      {/* API permissions — the grants this service principal actually holds.
          Reloads the list on change: the Permissions and Tier columns here are
          derived from the grants themselves, so a revoked permission must stop
          counting towards the tier badge. */}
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
