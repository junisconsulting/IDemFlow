/**
 * TanStack Table column definitions for the Enterprise Applications table.
 *
 * Each column maps to a property of EnterpriseApp and declares:
 *   - An accessor (how to extract the value from the row)
 *   - A cell renderer (what the admin sees in each cell)
 *   - A filterFn + filterMeta (which filter UI and matching logic to use)
 *   - Sorting behavior (ascending/descending comparators)
 *
 * The expand toggle column has no filter or sort.
 * The Tier column shows the highest tier of the granted application permissions.
 */

import { createColumnHelper } from "@tanstack/react-table";
import {
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  KeyRound,
  ExternalLink,
  UserCheck,
  UserX,
  Eye,
  EyeOff,
  Ban,
  CircleCheck,
  Trash2,
  MailWarning,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { APP_TYPES } from "@/lib/apps/appType";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LifecycleStatusBadge } from "@/components/shared/LifecycleStatusBadge";
import { RowActionsMenu } from "@/components/shared/RowActionsMenu";
import { getEntraServicePrincipalUrl } from "@/lib/urls";
import {
  enterpriseAppActions,
  isHiddenFromUsers,
  type EnterpriseAppAction,
} from "@/lib/apps/enterpriseAppActions";
import { OwnerManagerPopover } from "@/components/apps/OwnerManagerPopover";
import { formatDate, daysSince } from "@/lib/dateUtils";
import { expiringWithinDaysOf } from "@/lib/listUrlFilters";
import { LastUsageValue } from "@/components/apps/LastUsageValue";
import { APP_TIER_OPTIONS, appTierText } from "@/types/appRegistration";
import { AppTierCell } from "@/components/apps/AppTierCell";
import type { ActivitySourceDiagnostic } from "@/types/appRegistration";
import type { EnterpriseApp } from "@/types/enterpriseApp";
import {
  textContainsFilterFn,
  booleanFilterFn,
  dateRangeFilterFn,
  enumFilterFn,
  knownOnly,
  createSelectColumn,
} from "@/components/data-table";
import type { OwnerSearchFilterValue } from "@/components/data-table";

const columnHelper = createColumnHelper<EnterpriseApp>();

/**
 * Classify the credential status of an app for enum filtering.
 * Returns "Expired", "Expiring" (within `expiringDays`, 30 by default),
 * "Valid", or "None" based on the earliest credential expiry and whether any
 * credentials are expired.
 */
function getCredentialStatus(app: EnterpriseApp, expiringDays = 30): string {
  if (!app.earliestCredentialExpiry) return "None";
  const days = daysSince(app.earliestCredentialExpiry);
  if (app.hasExpiredCredentials) return "Expired";
  if (days !== null && days <= 0 && Math.abs(days) <= expiringDays) return "Expiring";
  return "Valid";
}

/**
 * Extract the last activity date for sorting and date-range filtering.
 * Returns the ISO date string or null if no activity data exists.
 */
function getLastActivityDate(app: EnterpriseApp): string | null {
  return app.lastActivity?.lastActivityDateTime ?? null;
}

/** Row-level actions the Enterprise Apps page can supply. */
export interface EnterpriseAppActionCallbacks {
  /** Opens the API permissions sheet for a single service principal */
  onManagePermissions: (app: EnterpriseApp) => void;
  /** Opens the confirmation dialog of one app action */
  onAction: (app: EnterpriseApp, action: EnterpriseAppAction) => void;
  /** Delete & notify owners needs the IDemFlow Admin role (spec decision 18) */
  isIdemflowAdmin: boolean;
  /** IDemFlow's own apps (lower-cased appIds; `null` = not known yet): Disable and Delete are blocked on them */
  ownAppIds: ReadonlySet<string> | null;
  /** Why the settings, and with them the own apps, are not read yet (useSettings); null once read */
  configHold: string | null;
}

/** Menu label and icon of each app action — verb first, no entity noun. */
const ACTION_ITEMS: Record<EnterpriseAppAction, { label: string; icon: LucideIcon }> = {
  requireAssignment: { label: "Require assignment", icon: UserCheck },
  stopRequiringAssignment: { label: "Stop requiring assignment", icon: UserX },
  hide: { label: "Hide from users", icon: EyeOff },
  show: { label: "Show to users", icon: Eye },
  disable: { label: "Disable", icon: Ban },
  enable: { label: "Enable", icon: CircleCheck },
  delete: { label: "Delete", icon: Trash2 },
  deleteAndNotify: { label: "Delete & notify owners", icon: MailWarning },
};

/**
 * Build column definitions for the Enterprise Apps table.
 * Takes activityDiagnostics as a parameter so the "Last Usage" cell
 * can show a diagnostic tooltip when sign-in data is unavailable.
 */
export function getEnterpriseAppColumns(
  activityDiagnostics: ActivitySourceDiagnostic[],
  onOwnersUpdated: (spObjectId: string, newOwners: EnterpriseApp["owners"]) => void,
  actions?: EnterpriseAppActionCallbacks,
  pendingAppIds?: ReadonlySet<string>
) {
  return [
    // ── Bulk select column (checkbox) ─────────────────────────────────
    createSelectColumn<EnterpriseApp>((r) => r.displayName),

    // ── Expand toggle ─────────────────────────────────────────────────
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
      size: 30,
    }),

    // ── Display Name (+ appId subtitle) ───────────────────────────────
    columnHelper.accessor("displayName", {
      header: "Display Name",
      enableHiding: false,
      cell: ({ row }) => (
        <div>
          <span className="font-medium">{row.original.displayName}</span>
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

    // ── Publisher ──────────────────────────────────────────────────────
    columnHelper.accessor("publisherName", {
      header: "Publisher",
      cell: ({ getValue }) => (
        <span className="text-sm text-muted-foreground">
          {getValue() || "--"}
        </span>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Publisher",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── Status (Enabled / Disabled) ───────────────────────────────────
    columnHelper.accessor("accountEnabled", {
      header: "Status",
      cell: ({ getValue, row }) => (
        <LifecycleStatusBadge
          status={getValue() ? "enabled" : "disabled"}
          since={{ objectId: row.original.id, kind: "servicePrincipal" }}
        />
      ),
      filterFn: booleanFilterFn,
      meta: {
        displayName: "Status",
        filterMeta: {
          filterVariant: "boolean" as const,
          trueLabel: "Enabled",
          falseLabel: "Disabled",
        },
      },
    }),

    // ── Type (lib/apps/appType.ts) ───────────────────────────────────
    // Names where a row comes from — and for managed identities why several
    // columns (owners, credentials, publisher) are structurally empty, so an
    // empty cell reads as "does not apply" instead of "none configured". No
    // column filter: the page's type selector decides what is loaded.
    columnHelper.accessor("appType", {
      header: "Type",
      cell: ({ getValue }) => {
        const type = APP_TYPES.find((t) => t.value === getValue())!;
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge
                variant="outline"
                className={
                  type.value === "managedIdentity"
                    ? "bg-sky-100 text-sky-800 border-sky-300 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-700"
                    : undefined
                }
              >
                {type.label}
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{type.description}</TooltipContent>
          </Tooltip>
        );
      },
      meta: { displayName: "Type" },
    }),

    // ── Assignment Required (servicePrincipal.appRoleAssignmentRequired) ─
    columnHelper.accessor("assignmentRequired", {
      header: "Assignment Required",
      cell: ({ getValue }) => {
        const required = getValue();
        return (
          <Badge
            variant="outline"
            className={
              required
                ? "bg-muted text-muted-foreground border-border"
                : "bg-amber-100 text-amber-800 border-amber-200"
            }
            title={
              required
                ? "Only assigned users and groups can get a token for this app."
                : "Every user in the tenant can sign in to this app — assignment is not enforced."
            }
          >
            {required ? "Required" : "Not required"}
          </Badge>
        );
      },
      filterFn: booleanFilterFn,
      meta: {
        displayName: "Assignment Required",
        filterMeta: {
          filterVariant: "boolean" as const,
          trueLabel: "Required",
          falseLabel: "Not required",
        },
      },
    }),

    // ── Visible to Users (HideApp tag hides the app from My Apps) ─────
    // Does not apply to managed identities (no user sign-in, never in My
    // Apps): undefined there, so they render "—" and no filter matches them.
    columnHelper.accessor((row) => (row.appType === "managedIdentity" ? undefined : !isHiddenFromUsers(row.tags)), {
      id: "visibleToUsers",
      header: "Visible to Users",
      sortUndefined: 1,
      cell: ({ getValue }) => {
        const visible = getValue();
        if (visible === undefined) {
          return (
            <span className="text-muted-foreground" title="Does not apply: managed identities have no user sign-in.">
              —
            </span>
          );
        }
        return (
          <Badge
            variant="outline"
            className={visible ? undefined : "bg-muted text-muted-foreground border-border"}
            title={
              visible
                ? "Assigned users see this app in My Apps."
                : "Hidden from My Apps (HideApp tag) — users can still sign in."
            }
          >
            {visible ? "Visible" : "Hidden"}
          </Badge>
        );
      },
      filterFn: knownOnly((app: EnterpriseApp) => app.appType !== "managedIdentity", booleanFilterFn),
      meta: {
        displayName: "Visible to Users",
        filterMeta: {
          filterVariant: "boolean" as const,
          trueLabel: "Visible",
          falseLabel: "Hidden",
        },
      },
    }),

    // ── Created date ──────────────────────────────────────────────────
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
        // Azure owns a managed identity's lifecycle; it cannot hold owners (decision 12a).
        if (app.appType === "managedIdentity") {
          return (
            <span className="text-muted-foreground" title="Does not apply: managed identities cannot hold owners.">
              —
            </span>
          );
        }
        return (
          <OwnerManagerPopover
            resourceType="servicePrincipal"
            resourceId={app.id}
            resourceName={app.displayName}
            owners={app.owners}
            onOwnersUpdated={(newOwners) => onOwnersUpdated(app.id, newOwners)}
          />
        );
      },
      /**
       * Owner search filter: matches by owner display name or "no owner".
       * A service-principal owner counts as an owner; a managed identity is
       * never "no owner", since it cannot hold one (decision 12a).
       */
      filterFn: (row, _columnId, filterValue: OwnerSearchFilterValue) => {
        if (!filterValue) return true;
        const { names, noOwner } = filterValue;
        const owners = row.original.owners;
        const ownerless = owners.length === 0 && row.original.appType !== "managedIdentity";

        if (noOwner && ownerless) return true;
        if (noOwner && names.length === 0) return ownerless;
        if (names.length === 0 && !noOwner) return true;
        if (owners.length === 0) return false;

        return owners.some((o) => names.includes(o.displayName));
      },
      meta: {
        displayName: "Owners",
        filterMeta: { filterVariant: "owner-search" as const },
        getOwnerNames: (row: unknown) =>
          (row as EnterpriseApp).owners.map((o) => o.displayName),
      },
    }),

    // ── Credentials (earliest expiry with color coding) ───────────────
    columnHelper.accessor(
      (row) => getCredentialStatus(row),
      {
        id: "credentialStatus",
        header: "Credentials",
        cell: ({ row }) => {
          const app = row.original;
          const credDays = daysSince(app.earliestCredentialExpiry);
          const isCredExpired =
            app.earliestCredentialExpiry &&
            credDays !== null &&
            credDays > 0;
          const isCredExpiring =
            app.earliestCredentialExpiry &&
            credDays !== null &&
            credDays <= 0 &&
            Math.abs(credDays) <= 30;

          if (app.earliestCredentialExpiry) {
            return (
              <span
                className={`text-sm ${
                  isCredExpired
                    ? "text-red-600 font-semibold"
                    : isCredExpiring
                      ? "text-amber-600 font-medium"
                      : "text-muted-foreground"
                }`}
              >
                {formatDate(app.earliestCredentialExpiry)}
                {isCredExpired && " (expired)"}
                {isCredExpiring && ` (${Math.abs(credDays!)}d left)`}
              </span>
            );
          }
          return (
            <span className="text-xs text-muted-foreground">
              No credentials
            </span>
          );
        },
        /** The enum filter, plus "Expiring within N days" from `credentials=expiring:<days>` (decision 28a). */
        filterFn: (row, columnId, filterValue: string[]) =>
          enumFilterFn(row, columnId, filterValue) ||
          filterValue.some((v) => {
            const days = expiringWithinDaysOf(v);
            return days !== null && getCredentialStatus(row.original, days) === "Expiring";
          }),
        sortingFn: (rowA, rowB) => {
          const aT = rowA.original.earliestCredentialExpiry
            ? new Date(rowA.original.earliestCredentialExpiry).getTime()
            : Infinity;
          const bT = rowB.original.earliestCredentialExpiry
            ? new Date(rowB.original.earliestCredentialExpiry).getTime()
            : Infinity;
          return aT - bT;
        },
        meta: {
          displayName: "Credentials",
          filterMeta: {
            filterVariant: "enum" as const,
            options: [
              { label: "Expired", value: "Expired" },
              { label: "Expiring (<30d)", value: "Expiring" },
              { label: "Valid", value: "Valid" },
              { label: "No credentials", value: "None" },
            ],
          },
        },
      }
    ),

    // ── Last Usage (activity date with color-coded staleness) ─────────
    columnHelper.accessor(
      (row) => getLastActivityDate(row),
      {
        id: "lastActivity",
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
                // Only this tenant's own apps (never a managed identity) whose
                // row shows no credential; the tooltip read decides.
                credentialCheck={
                  app.appType === "myOrg" && app.earliestCredentialExpiry === null && !app.hasExpiredCredentials
                    ? { servicePrincipalId: app.id, appId: app.appId, servicePrincipalType: app.servicePrincipalType }
                    : undefined
                }
              />
            );
          }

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
                  <p className="font-medium mb-1">Sign-in data unavailable</p>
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

          return <span className="text-xs text-muted-foreground">Never</span>;
        },
        // A still-loading row must not match "Never" (or any range).
        filterFn: knownOnly((app) => app.lastActivity !== undefined, dateRangeFilterFn),
        meta: {
          displayName: "Last Usage",
          filterMeta: {
            filterVariant: "date-range" as const,
            includeNever: true,
          },
        },
      }
    ),

    // ── Permissions (total count with A/D breakdown) ──────────────────
    columnHelper.accessor((row) => row.permissions.length, {
      id: "permissionCount",
      header: "Permissions",
      cell: ({ row }) => {
        const perms = row.original.permissions;
        return (
          <div className="flex items-center gap-2">
            <span className="text-sm">{perms.length}</span>
            {perms.length > 0 && (
              <span className="text-xs text-muted-foreground">
                ({perms.filter((p) => p.type === "Application").length}A/
                {perms.filter((p) => p.type === "Delegated").length}D)
              </span>
            )}
          </div>
        );
      },
      /** Permission filter: app matches if it holds ANY of the selected permissions */
      // Name-only by design. "Who holds X" per API, per type and with its paths is the Permission Check page (see its header).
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
          (row as EnterpriseApp).permissions.map((p) => p.name),
      },
    }),

    // ── Tier (highest tier of the granted application permissions) ────
    columnHelper.accessor((row) => appTierText(row.permissions), {
      id: "tier",
      header: "Tier",
      cell: ({ row }) => <AppTierCell granted={row.original.permissions} />,
      filterFn: enumFilterFn,
      // By APP_TIER_OPTIONS: T0, Unknown, T1, Unclassified, T2, "—" last (decision 8b).
      sortingFn: (rowA, rowB, id) =>
        APP_TIER_OPTIONS.indexOf(rowA.getValue(id)) - APP_TIER_OPTIONS.indexOf(rowB.getValue(id)),
      meta: {
        displayName: "Tier",
        filterMeta: {
          filterVariant: "enum" as const,
          options: APP_TIER_OPTIONS.map((label) => ({ label, value: label })),
        },
      },
    }),

    // ── Actions column ────────────────────────────────────────────────
    // Only rendered when the page supplies callbacks, matching the App
    // Registrations table — a read-only mount stays read-only.
    ...(actions
      ? [
          columnHelper.display({
            id: "actions",
            header: () => null,
            enableHiding: false,
            cell: ({ row }) => {
              const app = row.original;
              // App actions (decisions 5–7, 18), then destructive, then utility.
              const appItems = enterpriseAppActions(app, {
                isIdemflowAdmin: actions.isIdemflowAdmin,
                isOwnApp: actions.ownAppIds && actions.ownAppIds.has(app.appId.toLowerCase()),
                configHold: actions.configHold,
              }).map(({ action, disabledReason }) => ({
                id: action,
                ...ACTION_ITEMS[action],
                destructive: action === "delete" || action === "deleteAndNotify",
                separatorBefore: action === "delete",
                disabledReason,
                onSelect: () => actions.onAction(app, action),
              }));
              return (
                <RowActionsMenu
                  label={app.displayName}
                  isPending={pendingAppIds?.has(app.id)}
                  actions={[
                    ...appItems,
                    {
                      id: "permissions",
                      label: "Manage API permissions",
                      icon: KeyRound,
                      separatorBefore: true,
                      onSelect: () => actions.onManagePermissions(app),
                    },
                    {
                      id: "portal",
                      label: "Open in Entra Portal",
                      icon: ExternalLink,
                      href: getEntraServicePrincipalUrl(app.id, app.appId),
                    },
                  ]}
                />
              );
            },
          }),
        ]
      : []),
  ];
}

/**
 * Global filter function that searches across multiple fields of an enterprise app.
 * Used with TanStack Table's globalFilterFn to power the search input.
 * Searches: displayName, appId, publisherName, notes, owner names/UPNs, permission names.
 */
export function enterpriseAppGlobalFilterFn(
  row: { original: EnterpriseApp },
  _columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;
  const lower = filterValue.toLowerCase();
  const app = row.original;

  const searchFields = [
    app.displayName,
    app.appId,
    app.publisherName ?? "",
    app.notes ?? "",
    ...app.owners.map((o) => o.displayName),
    ...app.owners.map((o) => o.userPrincipalName),
    ...app.permissions.map((p) => p.name),
  ];

  return searchFields.some((f) => f.toLowerCase().includes(lower));
}
