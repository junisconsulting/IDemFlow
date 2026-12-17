/**
 * TanStack Table column definitions for the App Registration table.
 *
 * Each column defines its accessor, cell renderer, sort behaviour, and
 * per-column filter configuration (via meta.filterMeta). The filter variant
 * drives which UI renders in the DataTableColumnHeader popover.
 *
 * Computed columns (ownerCount, credentialStatus, lastUsageDays, permissionCount,
 * tier) derive their values from the AppRegistration object so TanStack
 * Table can sort and filter on them natively.
 */

import { ownAppReason } from "@/lib/apps/enterpriseAppActions";
import { createColumnHelper } from "@tanstack/react-table";
import type { Row } from "@tanstack/react-table";
import {
  ChevronDown,
  ChevronRight,
  AlertCircle,
  AlertTriangle,
  KeyRound,
  FileKey2,
  Link2,
  MoreHorizontal,
  Ban,
  Play,
  Trash2,
  ExternalLink,
  RotateCcw,
  Mail,
  Loader2,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PermissionBadge } from "@/components/apps/PermissionBadge";
import { LifecycleStatusBadge } from "@/components/shared/LifecycleStatusBadge";
import { OwnerManagerPopover } from "@/components/apps/OwnerManagerPopover";
import {
  ServiceManagementReferencePopover,
  ServiceManagementReferenceValue,
} from "@/components/apps/ServiceManagementReferencePopover";
import { formatDate, daysSince } from "@/lib/dateUtils";
import { LastUsageValue } from "@/components/apps/LastUsageValue";
import { APP_TIER_OPTIONS, appTierRank, appTierText, requestedNotGranted } from "@/types/appRegistration";
import { AppTierCell } from "@/components/apps/AppTierCell";
import { tierText } from "@/lib/tiers";
import { credentialStatus } from "@/lib/apps/credentials";
import type {
  AppRegistration,
  AppCredential,
  ActivitySourceDiagnostic,
} from "@/types/appRegistration";
import {
  enumFilterFn,
  dateRangeFilterFn,
  knownOnly,
  textContainsFilterFn,
  textWithEmptyFilterFn,
  createSelectColumn,
} from "@/components/data-table";
import type { CredentialFilterValue, OwnerSearchFilterValue } from "@/components/data-table";

// ── Helpers ──────────────────────────────────────────────────────────────

/** Credential type icon component */
function CredentialIcon({ type }: { type: AppCredential["type"] }) {
  switch (type) {
    case "Secret":
      return <KeyRound className="h-3.5 w-3.5 shrink-0" />;
    case "Certificate":
      return <FileKey2 className="h-3.5 w-3.5 shrink-0" />;
    case "FederatedIdentity":
      return <Link2 className="h-3.5 w-3.5 shrink-0" />;
  }
}

const credentialTypeLabel: Record<AppCredential["type"], string> = {
  Secret: "Secret",
  Certificate: "Certificate",
  FederatedIdentity: "Federated",
};

const statusColor: Record<AppCredential["status"], string> = {
  expired: "text-red-600",
  expiring: "text-amber-600",
  active: "text-muted-foreground",
};

// ── Column definitions ───────────────────────────────────────────────────

const columnHelper = createColumnHelper<AppRegistration>();

/**
 * Build column definitions for the App Registration table.
 *
 * Takes activityDiagnostics as a parameter so the "Last Usage" cell can
 * show diagnostic warnings when sign-in data is unavailable.
 */
/** Callbacks for row-level actions on app registrations */
export interface AppActionCallbacks {
  onDisable: (app: AppRegistration) => void;
  onEnable: (app: AppRegistration) => void;
  onDelete: (app: AppRegistration) => void;
  onRestore: (app: AppRegistration) => void;
  /** Opens the disable+notify dialog for a single app registration */
  onDisableAndNotify: (app: AppRegistration) => void;
  /** Opens the delete+notify dialog for a single app registration */
  onDeleteAndNotify: (app: AppRegistration) => void;
  /** Opens the API permissions sheet for a single app registration */
  onManagePermissions: (app: AppRegistration) => void;
  /** IDemFlow's own apps (lower-cased appIds; `null` = not known yet): disable and delete are blocked on them */
  ownAppIds: ReadonlySet<string> | null;
  /** Why the settings, and with them the own apps, are not read yet (useSettings); null once read */
  configHold: string | null;
}

export function getAppRegistrationColumns(
  activityDiagnostics: ActivitySourceDiagnostic[],
  onOwnersUpdated: (appObjectId: string, newOwners: AppRegistration["owners"]) => void,
  /** Patches the cached service management reference after the cell popover wrote it */
  onServiceManagementReferenceUpdated: (appObjectId: string, value: string | null) => void,
  actions?: AppActionCallbacks,
  /**
   * Set of app object IDs whose lifecycle action is currently in flight.
   * Used to show an inline spinner on the status badge and to disable the
   * row's actions dropdown so admins can't fire a second action against
   * the same row while Graph is still catching up (beta isDisabled is
   * eventually consistent for several seconds after PATCH).
   */
  pendingAppIds?: ReadonlySet<string>
) {
  return [
    // ── Bulk select column (checkbox) ──────────────────────────────────
    createSelectColumn<AppRegistration>((r) => r.displayName),

    // ── Expand toggle ──────────────────────────────────────────────────
    columnHelper.display({
      id: "expand",
      header: () => null,
      enableHiding: false,
      cell: ({ row }) => (
        <button
          type="button"
          className="p-0"
          onClick={(e) => {
            e.stopPropagation();
            row.toggleExpanded();
          }}
          aria-label={row.getIsExpanded() ? "Collapse row" : "Expand row"}
        >
          {row.getIsExpanded() ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      ),
      enableSorting: false,
      enableColumnFilter: false,
    }),

    // ── Display Name + appId subtitle ──────────────────────────────────
    columnHelper.accessor("displayName", {
      header: "Display Name",
      enableHiding: false,
      cell: ({ row }) => (
        <div>
          {row.original.displayName}
          <span className="block text-xs font-mono text-muted-foreground truncate max-w-[220px]">
            {row.original.appId}
          </span>
        </div>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Display Name",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── Audience ───────────────────────────────────────────────────────
    columnHelper.accessor("signInAudience", {
      header: "Audience",
      cell: ({ getValue }) => (
        <span className="text-sm text-muted-foreground">
          {getValue() || "--"}
        </span>
      ),
      filterFn: enumFilterFn,
      meta: {
        displayName: "Audience",
        filterMeta: {
          filterVariant: "enum" as const,
          options: [
            { label: "My Org Only", value: "AzureADMyOrg" },
            { label: "Multiple Orgs", value: "AzureADMultipleOrgs" },
            {
              label: "Multiple Orgs + Personal",
              value: "AzureADandPersonalMicrosoftAccount",
            },
            { label: "Personal Only", value: "PersonalMicrosoftAccount" },
          ],
        },
      },
    }),

    // ── Status (app registration lifecycle: enabled / disabled / deleted) ──
    columnHelper.accessor("registrationStatus", {
      header: "Status",
      cell: ({ getValue, row }) => {
        const isPending = pendingAppIds?.has(row.original.id) ?? false;
        return (
          <div className="flex items-center gap-1.5">
            <LifecycleStatusBadge
              status={getValue()}
              since={{ objectId: row.original.id, kind: "application", deletedDateTime: row.original.deletedDateTime }}
            />
            {isPending && (
              <Loader2
                className="h-3 w-3 animate-spin text-muted-foreground"
                aria-label="Updating status"
              />
            )}
          </div>
        );
      },
      filterFn: enumFilterFn,
      meta: {
        displayName: "Status",
        filterMeta: {
          filterVariant: "enum" as const,
          options: [
            { label: "Enabled", value: "enabled" },
            { label: "Disabled", value: "disabled" },
            { label: "Deleted", value: "deleted" },
          ],
        },
      },
    }),

    // ── Created date ───────────────────────────────────────────────────
    columnHelper.accessor("createdDateTime", {
      header: "Created",
      cell: ({ getValue }) => (
        <span className="text-sm text-muted-foreground">
          {formatDate(getValue())}
        </span>
      ),
      filterFn: dateRangeFilterFn,
      meta: {
        displayName: "Created",
        filterMeta: {
          filterVariant: "date-range" as const,
          includeNever: false,
        },
      },
    }),

    // ── Owners (click-to-manage popover with current list + typeahead) ─
    columnHelper.accessor((row) => row.owners.length, {
      id: "ownerCount",
      header: "Owners",
      cell: ({ row }) => {
        const app = row.original;
        // Deleted apps cannot have their owners modified via Graph API
        if (app.registrationStatus === "deleted") {
          return (
            <span className="text-xs text-muted-foreground italic">
              (deleted)
            </span>
          );
        }
        return (
          <OwnerManagerPopover
            resourceType="application"
            resourceId={app.id}
            resourceName={app.displayName}
            owners={app.owners}
            onOwnersUpdated={(newOwners) => onOwnersUpdated(app.id, newOwners)}
          />
        );
      },
      /** Owner search filter: matches by owner display name or "no owner" */
      filterFn: (row, _columnId, filterValue: OwnerSearchFilterValue) => {
        if (!filterValue) return true;
        const { names, noOwner } = filterValue;
        const owners = row.original.owners;

        if (noOwner && owners.length === 0) return true;
        if (noOwner && names.length === 0) return owners.length === 0;
        if (names.length === 0 && !noOwner) return true;
        if (owners.length === 0) return false;

        return owners.some((o) => names.includes(o.displayName));
      },
      meta: {
        displayName: "Owners",
        filterMeta: { filterVariant: "owner-search" as const },
        getOwnerNames: (row: unknown) =>
          (row as AppRegistration).owners.map((o) => o.displayName),
      },
    }),

    // ── Service management reference (CMDB), editable in the cell ──────
    columnHelper.accessor((row) => row.serviceManagementReference ?? "", {
      id: "serviceManagementReference",
      header: "Service Mgmt Ref",
      cell: ({ row }) => {
        const app = row.original;
        // A deleted app cannot be written, as in the owners column
        if (app.registrationStatus === "deleted") {
          return <span className="text-xs text-muted-foreground italic">(deleted)</span>;
        }
        return (
          <ServiceManagementReferencePopover
            appObjectId={app.id}
            appName={app.displayName}
            value={app.serviceManagementReference}
            onUpdated={(value) => onServiceManagementReferenceUpdated(app.id, value)}
          />
        );
      },
      filterFn: textWithEmptyFilterFn,
      meta: {
        displayName: "Service Mgmt Ref",
        filterMeta: { filterVariant: "text-with-empty" as const, emptyLabel: "No reference" },
      },
    }),

    // ── Credentials (compound filter: type × status) ───────────────────
    columnHelper.accessor((row) => row.credentials.length, {
      id: "credentialStatus",
      header: "Credentials",
      cell: ({ row }) => {
        const app = row.original;
        if (app.credentials.length === 0) {
          return (
            <span className="text-xs text-muted-foreground">
              No credentials
            </span>
          );
        }

        const hasExpired = app.credentials.some((c) => c.status === "expired");
        const hasExpiring = app.credentials.some(
          (c) => c.status === "expiring"
        );
        const secrets = app.credentials.filter((c) => c.type === "Secret");
        const certs = app.credentials.filter((c) => c.type === "Certificate");
        const federated = app.credentials.filter(
          (c) => c.type === "FederatedIdentity"
        );

        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex items-center gap-1.5">
                {hasExpired && (
                  <AlertCircle className="h-3.5 w-3.5 text-red-600 shrink-0" />
                )}
                {!hasExpired && hasExpiring && (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                )}
                <span
                  className={`text-sm ${
                    hasExpired
                      ? "text-red-600 font-semibold"
                      : hasExpiring
                        ? "text-amber-600 font-medium"
                        : "text-muted-foreground"
                  }`}
                >
                  {[
                    secrets.length > 0 &&
                      `${secrets.length} Secret${secrets.length > 1 ? "s" : ""}`,
                    certs.length > 0 &&
                      `${certs.length} Cert${certs.length > 1 ? "s" : ""}`,
                    federated.length > 0 && `${federated.length} Federated`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent className="max-w-[320px]">
              <div className="space-y-1.5">
                {app.credentials.map((c) => (
                  <div
                    key={c.keyId}
                    className="flex items-center gap-2 text-xs"
                  >
                    <CredentialIcon type={c.type} />
                    <span className="font-medium">
                      {credentialTypeLabel[c.type]}
                    </span>
                    {c.displayName && (
                      <span className="text-muted-foreground truncate max-w-[120px]">
                        {c.displayName}
                      </span>
                    )}
                    {c.hint && (
                      <span className="text-muted-foreground">
                        ***{c.hint}
                      </span>
                    )}
                    {c.expiryDateTime ? (
                      <span className={statusColor[c.status]}>
                        {formatDate(c.expiryDateTime)}
                        {c.status === "expired" && " (expired)"}
                        {c.status === "expiring" &&
                          ` (${Math.abs(daysSince(c.expiryDateTime)!)}d left)`}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No expiry</span>
                    )}
                  </div>
                ))}
              </div>
            </TooltipContent>
          </Tooltip>
        );
      },
      /**
       * Compound filter: match credentials by type AND status. With an
       * "expiring within N days" bound (decision 28a) a credential's status is
       * judged against N days instead of the stored 30-day one.
       */
      filterFn: (row, _columnId, filterValue: CredentialFilterValue) => {
        if (!filterValue) return true;
        const { types, statuses, noCredentials, expiringWithinDays } = filterValue;
        const creds = row.original.credentials;
        const statusOf = (c: AppCredential) =>
          expiringWithinDays === undefined ? c.status : credentialStatus(c.expiryDateTime, expiringWithinDays);

        // "No credentials" toggle — show apps with zero credentials
        if (noCredentials && creds.length === 0) return true;

        // If only "No credentials" is checked and app has credentials, hide it
        if (noCredentials && types.length === 0 && statuses.length === 0) {
          return creds.length === 0;
        }

        // If app has no credentials and we're filtering by type/status, hide it
        if (creds.length === 0) return false;

        // Both dimensions selected: app must have a credential matching ANY type AND ANY status
        if (types.length > 0 && statuses.length > 0) {
          return creds.some(
            (c) => types.includes(c.type) && statuses.includes(statusOf(c))
          );
        }

        // Only types selected: app must have at least one credential of that type
        if (types.length > 0) {
          return creds.some((c) => types.includes(c.type));
        }

        // Only statuses selected: app must have at least one credential with that status
        if (statuses.length > 0) {
          return creds.some((c) => statuses.includes(statusOf(c)));
        }

        return true;
      },
      meta: {
        displayName: "Credentials",
        filterMeta: {
          filterVariant: "credential" as const,
          typeOptions: [
            { label: "Secrets", value: "Secret" },
            { label: "Certificates", value: "Certificate" },
            { label: "Federated", value: "FederatedIdentity" },
          ],
          statusOptions: [
            { label: "Expired", value: "expired" },
            { label: "Expiring Soon", value: "expiring" },
            { label: "Active", value: "active" },
          ],
        },
      },
    }),

    // ── Last Usage (computed from activity data) ──────────────────────
    columnHelper.accessor(
      (row) => row.lastActivity?.lastActivityDateTime ?? null,
      {
        id: "lastUsage",
        header: "Last Usage",
        cell: ({ row }) => {
          const app = row.original;
          // Still loading (a separate, slower query) — never "Never". After a
          // failed load the "No data" branch below explains it instead.
          if (
            app.lastActivity === undefined &&
            !activityDiagnostics.some((d) => d.status === "error")
          ) {
            return (
              <span
                className="animate-pulse text-xs text-muted-foreground"
                title="Loading sign-in activity…"
              >
                …
              </span>
            );
          }
          if (app.lastActivity) {
            return (
              <LastUsageValue
                activity={app.lastActivity}
                // The row shows no credential on the application: the tooltip
                // reads the service principal's too before it rebooks. Its type
                // is known: servicePrincipalId comes only from the list's read of
                // servicePrincipalType 'Application' (none found = unknown).
                credentialCheck={
                  app.credentials.length === 0
                    ? { servicePrincipalId: app.servicePrincipalId, appId: app.appId, servicePrincipalType: "Application" }
                    : undefined
                }
              />
            );
          }

          // Show diagnostic warning when sign-in data retrieval failed
          if (activityDiagnostics.some((d) => d.status === "error")) {
            return (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1 text-xs text-amber-600 cursor-default">
                    <AlertTriangle className="h-3 w-3" />
                    No data
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-[260px]">
                  <p className="font-medium mb-1">
                    Sign-in data unavailable
                  </p>
                  {activityDiagnostics
                    .filter((d) => d.status === "error")
                    .map((d) => (
                      <p key={d.source} className="text-xs">
                        {d.source}: {d.hint}
                      </p>
                    ))}
                </TooltipContent>
              </Tooltip>
            );
          }

          return (
            <span className="text-xs text-muted-foreground">Never</span>
          );
        },
        // A still-loading row must not match "Never" (or any range).
        filterFn: knownOnly((app) => app.lastActivity !== undefined, dateRangeFilterFn),
        sortingFn: (rowA, rowB) => {
          const aTime = rowA.original.lastActivity?.lastActivityDateTime
            ? new Date(rowA.original.lastActivity.lastActivityDateTime).getTime()
            : 0;
          const bTime = rowB.original.lastActivity?.lastActivityDateTime
            ? new Date(rowB.original.lastActivity.lastActivityDateTime).getTime()
            : 0;
          return aTime - bTime;
        },
        meta: {
          displayName: "Last Usage",
          filterMeta: {
            filterVariant: "date-range" as const,
            includeNever: true,
          },
        },
      }
    ),

    // ── Permissions (count + A/D breakdown) ───────────────────────────
    columnHelper.accessor((row) => row.permissions.length, {
      id: "permissionCount",
      header: "Permissions",
      cell: ({ row }) => {
        const app = row.original;
        return (
          <div className="flex items-center gap-2">
            <span className="text-sm">{app.permissions.length}</span>
            {app.permissions.length > 0 && (
              <span className="text-xs text-muted-foreground">
                ({app.permissions.filter((p) => p.type === "Application").length}
                A/
                {app.permissions.filter((p) => p.type === "Delegated").length}D)
              </span>
            )}
          </div>
        );
      },
      /** Permission filter: app matches if it holds ANY of the selected permissions */
      filterFn: (row, _columnId, filterValue: string[]) => {
        if (!filterValue || filterValue.length === 0) return true;
        // shortcut: OR semantics — an app passes if it has at least one selected permission
        const names = row.original.permissions.map((p) => p.name);
        return filterValue.some((sel) => names.includes(sel));
      },
      meta: {
        displayName: "Permissions",
        filterMeta: { filterVariant: "permission-search" as const },
        getPermissionNames: (row: unknown) =>
          (row as AppRegistration).permissions.map((p) => p.name),
      },
    }),

    // ── Tier (highest tier of the GRANTED application permissions) ────
    // undefined while the grants load: matched by no filter, and sorted after
    // every value ascending (TanStack flips it descending). A failed read is
    // "Unknown", never "—" (decision 8c).
    columnHelper.accessor(
      (row) =>
        row.grantedPermissions === undefined
          ? undefined
          : row.grantedPermissions === null
            ? tierText(undefined)
            : appTierText(row.grantedPermissions),
      {
        id: "tier",
        header: "Tier",
        sortUndefined: 1,
        cell: ({ row }) => <AppTierCell granted={row.original.grantedPermissions} />,
        // By APP_TIER_OPTIONS: T0, Unknown, T1, Unclassified, T2, "—" last (decision 8b).
        sortingFn: (rowA, rowB, id) =>
          APP_TIER_OPTIONS.indexOf(rowA.getValue(id)) - APP_TIER_OPTIONS.indexOf(rowB.getValue(id)),
        filterFn: knownOnly((app: AppRegistration) => app.grantedPermissions !== undefined, enumFilterFn),
        meta: {
          displayName: "Tier",
          filterMeta: {
            filterVariant: "enum" as const,
            options: APP_TIER_OPTIONS.map((label) => ({ label, value: label })),
          },
        },
      }
    ),

    // ── Actions column ────────────────────────────────────────────────
    ...(actions
      ? [
          columnHelper.display({
            id: "actions",
            header: () => null,
            enableHiding: false,
            cell: ({ row }) => {
              const app = row.original;
              const isDeleted = app.registrationStatus === "deleted";
              const isDisabled = app.registrationStatus === "disabled";
              const isPending = pendingAppIds?.has(app.id) ?? false;
              // Disabling or deleting IDemFlow's own registration would cut IDemFlow off; Enable and Restore stay.
              const ownReason = ownAppReason(
                actions.ownAppIds && actions.ownAppIds.has(app.appId.toLowerCase()),
                actions.configHold,
              );
              const isOwnApp = ownReason !== undefined;
              const portalUrl = `https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Overview/appId/${app.appId}`;

              return (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild disabled={isPending}>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={(e) => e.stopPropagation()}
                      disabled={isPending}
                      aria-label={
                        isPending
                          ? `Action in progress for ${app.displayName}`
                          : `Actions for ${app.displayName}`
                      }
                    >
                      {isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <MoreHorizontal className="h-4 w-4" />
                      )}
                      <span className="sr-only">Actions for {app.displayName}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                    {isDeleted ? (
                      <DropdownMenuItem onClick={() => actions.onRestore(app)}>
                        <RotateCcw className="h-4 w-4" />
                        Restore App
                      </DropdownMenuItem>
                    ) : (
                      <>
                        {ownReason && (
                          <p className="px-2 py-1.5 text-xs text-muted-foreground">{ownReason}</p>
                        )}
                        {isDisabled ? (
                          <DropdownMenuItem onClick={() => actions.onEnable(app)}>
                            <Play className="h-4 w-4" />
                            Enable App
                          </DropdownMenuItem>
                        ) : (
                          <>
                            <DropdownMenuItem disabled={isOwnApp} onClick={() => actions.onDisable(app)}>
                              <Ban className="h-4 w-4" />
                              Disable App
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={isOwnApp}
                              onClick={() => actions.onDisableAndNotify(app)}
                            >
                              <Mail className="h-4 w-4" />
                              Disable App &amp; send notification
                            </DropdownMenuItem>
                          </>
                        )}
                        <DropdownMenuItem
                          disabled={isOwnApp}
                          onClick={() => actions.onDelete(app)}
                          className="text-destructive focus:text-destructive"
                        >
                          <Trash2 className="h-4 w-4" />
                          Delete App
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={isOwnApp}
                          onClick={() => actions.onDeleteAndNotify(app)}
                          className="text-destructive focus:text-destructive"
                        >
                          <Mail className="h-4 w-4" />
                          Delete App &amp; send notification
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuSeparator />
                    {/* A deleted app is in the recycle bin — its permissions
                        cannot be read or changed until it is restored. */}
                    {!isDeleted && (
                      <DropdownMenuItem onClick={() => actions.onManagePermissions(app)}>
                        <KeyRound className="h-4 w-4" />
                        Manage API permissions
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem asChild>
                      <a href={portalUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-4 w-4" />
                        Open in Entra Portal
                      </a>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              );
            },
          }),
        ]
      : []),
  ];
}

// ── Expanded row renderer ────────────────────────────────────────────────

/**
 * Render the expanded detail panel for a single app registration row.
 *
 * Shows credentials breakdown grouped by type, the granted application
 * permissions and the requested ones never granted, both sorted by tier,
 * delegated permissions, and metadata (audience, tags, notes).
 */
export function renderExpandedAppRow(row: Row<AppRegistration>) {
  const app = row.original;
  const requestedOnly = app.grantedPermissions ? requestedNotGranted(app.permissions, app.grantedPermissions) : [];

  return (
    <div className="bg-muted/30 py-4 px-6">
      <div className="space-y-3">
        {/* Credentials breakdown grouped by type */}
        {app.credentials.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
              Credentials
            </h4>
            <div className="grid gap-1.5">
              {(["Secret", "Certificate", "FederatedIdentity"] as const).map(
                (type) => {
                  const group = app.credentials.filter(
                    (c) => c.type === type
                  );
                  if (group.length === 0) return null;
                  return (
                    <div key={type}>
                      <span className="text-xs font-medium text-foreground">
                        {credentialTypeLabel[type]}s ({group.length})
                      </span>
                      <div className="ml-4 mt-0.5 space-y-0.5">
                        {group.map((c) => (
                          <div
                            key={c.keyId}
                            className="flex items-center gap-2 text-xs"
                          >
                            <CredentialIcon type={c.type} />
                            <span className="text-muted-foreground">
                              {c.displayName || "(unnamed)"}
                            </span>
                            {c.hint && (
                              <span className="font-mono text-muted-foreground">
                                ***{c.hint}
                              </span>
                            )}
                            {c.issuer && (
                              <span className="text-muted-foreground truncate max-w-[200px]">
                                {c.issuer}
                              </span>
                            )}
                            {c.subject && (
                              <span className="text-muted-foreground truncate max-w-[200px]">
                                {c.subject}
                              </span>
                            )}
                            {c.expiryDateTime ? (
                              <Badge
                                variant="outline"
                                className={`text-[10px] px-1.5 py-0 ${
                                  c.status === "expired"
                                    ? "bg-red-50 text-red-700 border-red-200"
                                    : c.status === "expiring"
                                      ? "bg-amber-50 text-amber-700 border-amber-200"
                                      : "bg-green-50 text-green-700 border-green-200"
                                }`}
                              >
                                {c.status === "expired" && "Expired "}
                                {c.status === "expiring" &&
                                  `${Math.abs(daysSince(c.expiryDateTime)!)}d left \u00b7 `}
                                {c.status === "active" && "Valid \u00b7 "}
                                {formatDate(c.expiryDateTime)}
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="text-[10px] px-1.5 py-0 bg-muted"
                              >
                                No expiry
                              </Badge>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }
              )}
            </div>
          </div>
        )}

        {/* Granted application permissions, most privileged first: only
            these take effect and give the app its tier (decision 8) */}
        {app.grantedPermissions === undefined ? (
          <p className="text-sm text-muted-foreground animate-pulse">
            Loading the granted application permissions…
          </p>
        ) : app.grantedPermissions === null ? (
          <p className="text-sm text-muted-foreground">
            The granted application permissions are unknown: the service principals could not be read.
          </p>
        ) : (
          app.grantedPermissions.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
                Application Permissions (granted)
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {[...app.grantedPermissions]
                  .sort((a, b) => appTierRank(a.tier) - appTierRank(b.tier))
                  .map((p) => (
                    <PermissionBadge
                      key={`${p.resourceDisplayName}-${p.name}`}
                      permission={p}
                    />
                  ))}
              </div>
            </div>
          )
        )}

        {/* Requested but never granted: no effect, listed apart (decision 8).
            Only once the grants are known, so nothing reads "not granted" by guess. */}
        {requestedOnly.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
              Application Permissions (requested)
            </h4>
            <p className="text-xs text-muted-foreground mb-1.5">
              Requested by the app registration but not granted in this tenant, so they take no effect.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {requestedOnly
                .sort((a, b) => appTierRank(a.tier) - appTierRank(b.tier))
                .map((p) => (
                  <PermissionBadge
                    key={`${p.type}-${p.name}`}
                    permission={p}
                  />
                ))}
            </div>
          </div>
        )}

        {/* Delegated permissions (never tiered, so in configured order) */}
        {app.permissions.some((p) => p.type === "Delegated") && (
          <div>
            <h4 className="text-xs font-semibold uppercase text-muted-foreground mb-1.5">
              Delegated Permissions (configured)
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {app.permissions
                .filter((p) => p.type === "Delegated")
                .map((p) => (
                  <PermissionBadge
                    key={`${p.type}-${p.name}`}
                    permission={p}
                  />
                ))}
            </div>
          </div>
        )}

        {/* Empty permissions fallback */}
        {app.permissions.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No permissions configured.
          </p>
        )}

        {/* Metadata grid: registration status, SP status, audience, tags, notes */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-2 text-xs text-muted-foreground pt-2 border-t">
          {/* App Registration lifecycle status */}
          <div>
            <span className="font-semibold uppercase block mb-0.5">App Registration</span>
            <LifecycleStatusBadge
              status={app.registrationStatus}
              since={{ objectId: app.id, kind: "application", deletedDateTime: app.deletedDateTime }}
            />
          </div>

          {/* Service principal enabled/disabled status */}
          <div>
            <span className="font-semibold uppercase block mb-0.5">Service Principal</span>
            {app.accountEnabled === undefined ? (
              // Not loaded (yet) — pending or failed; the page says which.
              <span className="text-muted-foreground" title="Service principal state not loaded">—</span>
            ) : app.accountEnabled !== null ? (
              <LifecycleStatusBadge
                status={app.accountEnabled ? "enabled" : "disabled"}
                since={app.servicePrincipalId ? { objectId: app.servicePrincipalId, kind: "servicePrincipal" } : undefined}
              />
            ) : (
              <span className="text-muted-foreground">No service principal</span>
            )}
          </div>

          {/* Sign-in audience */}
          <div>
            <span className="font-semibold uppercase block mb-0.5">Audience</span>
            <span className="font-medium text-foreground">
              {app.signInAudience || "--"}
            </span>
          </div>

          {/* Tags as individual badges */}
          <div>
            <span className="font-semibold uppercase block mb-0.5">Tags</span>
            {app.tags.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {app.tags.map((tag) => (
                  <Badge key={tag} variant="outline" className="text-xs">
                    {tag}
                  </Badge>
                ))}
              </div>
            ) : (
              <span className="text-muted-foreground">No tags</span>
            )}
          </div>

          {/* Service management reference (CMDB) — edited in its column */}
          <div className="col-span-2 md:col-span-3">
            <span className="font-semibold uppercase block mb-0.5">Service Management Reference</span>
            {app.serviceManagementReference ? (
              <span className="font-medium text-foreground">
                <ServiceManagementReferenceValue value={app.serviceManagementReference} />
              </span>
            ) : (
              <span className="text-muted-foreground">No reference</span>
            )}
          </div>

          {/* Notes — full width, scrollable if long */}
          <div className="col-span-2 md:col-span-3">
            <span className="font-semibold uppercase block mb-0.5">Notes</span>
            {app.notes ? (
              <p className="font-medium text-foreground whitespace-pre-wrap max-h-[80px] overflow-y-auto">
                {app.notes}
              </p>
            ) : (
              <span className="text-muted-foreground">No notes</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Global filter function ───────────────────────────────────────────────

/**
 * Global filter that searches across displayName, appId, notes, service management reference,
 * owner names/UPNs, and permission names. Used for the top-level
 * search box that covers all text fields simultaneously.
 */
export function appRegistrationGlobalFilterFn(
  row: Row<AppRegistration>,
  _columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;
  const lower = filterValue.toLowerCase();
  const app = row.original;

  const searchFields = [
    app.displayName,
    app.appId,
    app.notes ?? "",
    app.serviceManagementReference ?? "",
    app.registrationStatus, // allow searching "disabled", "deleted", "enabled"
    ...app.owners.map((o) => o.displayName),
    ...app.owners.map((o) => o.userPrincipalName),
    ...app.permissions.map((p) => p.name),
  ];

  return searchFields.some((f) => f.toLowerCase().includes(lower));
}
