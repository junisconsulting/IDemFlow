/**
 * Column definitions for the CloudUserTable using TanStack Table.
 *
 * Each column declares its accessor, cell renderer, filter variant, and sort
 * behavior. The DataTable infrastructure reads the `meta.filterMeta` to render
 * per-column filter popovers, and `meta.displayName` for filter chip labels.
 *
 * Cell rendering logic is preserved from the original CloudUserTable — badges,
 * tooltips, and status indicators remain identical.
 */

import type { ReactNode } from "react";
import { createColumnHelper } from "@tanstack/react-table";
import type { ColumnDef, FilterFnOption, Row } from "@tanstack/react-table";
import { Info } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LifecycleStatusBadge } from "@/components/shared/LifecycleStatusBadge";
import { UserTypeBadge } from "@/components/users/UserTypeBadge";
import { UserActionsMenu } from "@/components/users/UserActionsMenu";
import { UserReferencePopover } from "@/components/users/UserReferencePopover";
import { formatDate, formatRelativeTime, getEffectiveLastSignIn, daysSince } from "@/lib/dateUtils";
import { adminReasons, getAccountCategory } from "@/types/cloudUser";
import type { AdminRoles, CloudUser, SponsorInfo } from "@/types/cloudUser";
import type { ManagerInfo } from "@/types/adminAccountUser";
import {
  textContainsFilterFn,
  textWithEmptyFilterFn,
  enumFilterFn,
  dateRangeFilterFn,
  knownOnly,
  createSelectColumn,
} from "@/components/data-table";
import type { DateRangeFilterValue } from "@/components/data-table";
import { cellClass, matchesMethodsFilter, METHODS_FILTER_OPTIONS, type MethodBadge, type MethodsCell } from "@/lib/users/signInMethods";

const columnHelper = createColumnHelper<CloudUser>();

/**
 * The Last Sign-In date filter. With `orCreated` (`signin=idle:<days>`), an
 * account that never signed in is judged by its creation date, so a long-unused
 * invitation counts as idle. Inactive Guest Cleanup also counts the acceptance
 * of the invitation, which this filter leaves out.
 */
export function lastSignInFilterFn(row: Row<CloudUser>, columnId: string, value: DateRangeFilterValue): boolean {
  return value?.orCreated && !row.getValue(columnId)
    ? dateRangeFilterFn(row, "createdDateTime", value)
    : dateRangeFilterFn(row, columnId, value);
}

/**
 * "Unknown" with its reason: the info icon shows there is one, and the reason
 * opens on hover or keyboard focus — quicker and narrower than a native title.
 */
function unknownWithReason(reason: ReactNode) {
  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger className="inline-flex cursor-help items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        Unknown
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  );
}

/** Why a live user's sign-in activity can be unknown */
const SIGN_IN_UNREADABLE = (
  <>
    <p>Could not be read. Refresh to try again.</p>
    <p className="mt-1">Microsoft Graph returns sign-in activity only with:</p>
    <ul className="mt-0.5 list-disc pl-4">
      <li>AuditLog.Read.All</li>
      <li>a Microsoft Entra ID P1 or P2 license</li>
      <li>a role that may read sign-in logs</li>
    </ul>
  </>
);

/**
 * Cell for a manager/sponsor that is not known: "…" while the background
 * read is in flight, "Unknown" once it could not be read. Neither is "none",
 * and neither offers the edit popover — assigning over a value the admin
 * never saw would replace it blind.
 */
function unknownRelation(user: CloudUser) {
  return user.relationsSettled ? (
    unknownWithReason("Could not be read. Refresh to try again.")
  ) : (
    <span className="animate-pulse text-xs text-muted-foreground">…</span>
  );
}

/**
 * Filter function for the "Type" column.
 *
 * Behaves like the standard multi-select enum filter, but understands one
 * synthetic option — "Guest (Pending)" — that has no matching accessor value
 * because pending state lives on `externalUserState`, not on the category.
 *
 * A row matches when:
 *  - its plain category ("Admin Account" / "Guest" / "Cloud Member") is in
 *    the selected set — so "Guest" still covers every guest, accepted or not; OR
 *  - "Guest (Pending)" is selected and the row is a guest whose invitation
 *    has not yet been accepted.
 */
function userTypeFilterFn(
  row: Row<CloudUser>,
  columnId: string,
  filterValue: string[],
): boolean {
  if (!filterValue || filterValue.length === 0) return true;
  const category = row.getValue<string>(columnId);
  if (filterValue.includes(category)) return true;
  if (
    filterValue.includes("Guest (Pending)") &&
    // userType, not the category: a guest with a T0/T1 role is an admin account (ADR 0027)
    row.original.userType === "Guest" &&
    row.original.externalUserState === "PendingAcceptance"
  ) {
    return true;
  }
  return false;
}

/** Badge colours by how strong a method is (spec admin-passkey-read): device-bound green, synced amber, password only red. */
const TONE_CLASS: Record<MethodBadge["tone"], string> = {
  deviceBound: "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800",
  synced: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800",
  weak: "bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800",
  passkey: "",
  other: "",
};

/**
 * One admin account's Sign-in methods cell: its method badges, "…" while the
 * read runs, "Unknown" with the reason, or why it is not read (ADR 0028).
 */
function signInMethodsCell(cell: MethodsCell) {
  if (cell.kind === "loading") return <span className="animate-pulse text-xs text-muted-foreground">…</span>;
  if (cell.kind === "notRead") return <span className="text-xs text-muted-foreground">{cell.text}</span>;
  if (cell.kind === "unknown") return unknownWithReason(cell.reason);
  return (
    <div className="flex max-w-[360px] flex-wrap gap-1">
      {cell.badges.map((badge, i) => {
        const view = (
          <Badge variant="outline" className={`text-xs ${TONE_CLASS[badge.tone]}`}>
            {badge.label}
          </Badge>
        );
        return badge.tooltip ? (
          <Tooltip key={i} delayDuration={200}>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="cursor-help">{view}</span>
            </TooltipTrigger>
            {/* A merged badge lists every passkey: scroll rather than run off a short viewport */}
            <TooltipContent className="max-h-[60vh] max-w-xs overflow-y-auto whitespace-pre-line">{badge.tooltip}</TooltipContent>
          </Tooltip>
        ) : (
          <span key={i}>{view}</span>
        );
      })}
    </div>
  );
}

// ─── Action callbacks passed to the column factory ────────────────────────────
export interface CloudUserColumnActions {
  onDisable: (userId: string) => Promise<void>;
  onEnable: (userId: string) => Promise<void>;
  onDelete: (userId: string) => Promise<void>;
  onResendInvitation: (email: string) => Promise<void>;
  /** Restore a soft-deleted user from the recycle bin */
  onRestore: (userId: string) => Promise<void>;
  /** Open the disable+notification dialog for the given user */
  onDisableAndNotify: (user: CloudUser) => void;
  /** Open the delete+notification dialog for the given user */
  onDeleteAndNotify: (user: CloudUser) => void;
  /** Wraps an action with toast feedback and refetch */
  handleAction: (action: () => Promise<void>, successMessage: string) => Promise<void>;
  /** In-place cache patch after a manager is assigned/removed via the popover */
  onManagerChanged: (userId: string, manager: ManagerInfo | null) => void;
  /** In-place cache patch after a sponsor is assigned/removed via the popover */
  onSponsorsChanged: (userId: string, update: (prev: SponsorInfo[]) => SponsorInfo[]) => void;
}

/**
 * Build column definitions for the cloud user table.
 *
 * This is a factory function (not a constant) because the Actions column
 * needs callback references that differ per parent component instance.
 *
 * `adminAccountSuffixes` and `roles` are threaded through from the parent so
 * the factory does not have to read settings context directly — keeps it
 * pure and unit-testable without a SettingsProvider. `methodsOf` gives an
 * admin account's Sign-in methods cell, null for any other account.
 */
export function getCloudUserColumns(
  actions: CloudUserColumnActions,
  adminAccountSuffixes: string[] | null,
  roles: AdminRoles,
  methodsOf: (user: CloudUser) => MethodsCell | null,
): ColumnDef<CloudUser, unknown>[] {
  return [
    // ── Bulk select column (checkbox) ────────────────────────────────────
    createSelectColumn<CloudUser>((r) => r.displayName),

    // ── Display Name ────────────────────────────────────────────────────────
    columnHelper.accessor("displayName", {
      header: "Display Name",
      enableHiding: false,
      meta: {
        displayName: "Display Name",
        filterMeta: { filterVariant: "text" },
      },
      filterFn: textContainsFilterFn as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const user = row.original;
        return (
          <div className="font-medium">
            {user.displayName}
            {(user.companyName || user.department) && (
              <span className="block text-xs text-muted-foreground">
                {user.userType === "Guest"
                  ? user.companyName
                  : user.department}
              </span>
            )}
          </div>
        );
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── UPN ─────────────────────────────────────────────────────────────────
    columnHelper.accessor("userPrincipalName", {
      header: "UPN",
      meta: {
        displayName: "UPN",
        filterMeta: { filterVariant: "text" },
      },
      filterFn: textContainsFilterFn as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const user = row.original;
        return (
          <div className="max-w-[220px] truncate font-mono text-xs">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="cursor-default">
                  {user.userPrincipalName}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <p>{user.userPrincipalName}</p>
                {user.mail && user.mail !== user.userPrincipalName && (
                  <p className="text-xs text-muted-foreground">
                    Mail: {user.mail}
                  </p>
                )}
              </TooltipContent>
            </Tooltip>
          </div>
        );
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── Type (computed from account category) ───────────────────────────────
    columnHelper.accessor((row) => getAccountCategory(row, adminAccountSuffixes, roles), {
      id: "category",
      header: "Type",
      meta: {
        displayName: "Type",
        filterMeta: {
          filterVariant: "enum",
          options: [
            { label: "Admin Account", value: "Admin Account" },
            { label: "Guest", value: "Guest" },
            { label: "Guest (Pending)", value: "Guest (Pending)" },
            { label: "Cloud Member", value: "Cloud Member" },
          ],
        },
      },
      filterFn: userTypeFilterFn as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const user = row.original;
        const category = getAccountCategory(user, adminAccountSuffixes, roles);
        return (
          <div className="flex items-center gap-1">
            <UserTypeBadge category={category} />
            {user.userType === "Guest" &&
              user.externalUserState === "PendingAcceptance" && (
                <Badge
                  variant="outline"
                  className="text-xs bg-amber-100 text-amber-700 border-amber-200"
                >
                  Pending
                </Badge>
              )}
            {user.synced && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="outline" className="cursor-default text-xs">
                    Synced
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>Managed on-premises</TooltipContent>
              </Tooltip>
            )}
          </div>
        );
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── Admin because (ADR 0027): the roles that make it an admin account, or its name suffix ──
    columnHelper.accessor((row) => adminReasons(row, adminAccountSuffixes, roles).join("; "), {
      id: "adminBecause",
      header: "Admin because",
      meta: {
        displayName: "Admin because",
        filterMeta: { filterVariant: "text" },
      },
      filterFn: textContainsFilterFn as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const reasons = adminReasons(row.original, adminAccountSuffixes, roles);
        return (
          <div className="max-w-[320px] space-y-0.5 text-xs">
            {reasons.map((reason) => (
              <p key={reason}>{reason}</p>
            ))}
          </div>
        );
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── Sign-in methods (ADR 0028): admin accounts only, shown on the Admin accounts tab ──
    columnHelper.accessor((row) => {
      const cell = methodsOf(row);
      return cell ? cellClass(cell) : "";
    }, {
      id: "signInMethods",
      header: "Sign-in methods",
      // It exists on one tab only, so the Columns menu does not offer it (decision 43)
      enableHiding: false,
      enableSorting: false,
      meta: {
        displayName: "Sign-in methods",
        filterMeta: { filterVariant: "enum", options: [...METHODS_FILTER_OPTIONS] },
      },
      filterFn: ((row: Row<CloudUser>, _columnId: string, value: string[]) => {
        if (!value || value.length === 0) return true;
        const cell = methodsOf(row.original);
        return cell !== null && matchesMethodsFilter(cell, value);
      }) as FilterFnOption<CloudUser>,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const cell = methodsOf(row.original);
        return cell ? signInMethodsCell(cell) : null;
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── Status ──────────────────────────────────────────────────────────────
    // Tri-state lifecycle: enabled / disabled / deleted. "Deleted" entries
    // come from the directory recycle bin via /directory/deletedItems and
    // give admins post-mortem visibility for accounts removed in the last
    // 30 days. Filter is enum-based so admins can isolate just the
    // recycle-bin items at a glance. The deletion timestamp is exposed
    // separately via the dedicated "Deleted On" CSV column and is
    // available on the user object for any future detail pane — keeping
    // the row Status cell to a single badge stays visually consistent
    // with the App Registrations table.
    columnHelper.accessor("userStatus", {
      header: "Status",
      meta: {
        displayName: "Status",
        filterMeta: {
          filterVariant: "enum",
          options: [
            { label: "Enabled", value: "enabled" },
            { label: "Disabled", value: "disabled" },
            { label: "Deleted", value: "deleted" },
          ],
        },
      },
      filterFn: enumFilterFn as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => (
        <LifecycleStatusBadge
          status={row.original.userStatus}
          since={{ objectId: row.original.id, kind: "user", deletedDateTime: row.original.deletedDateTime }}
        />
      ),
    }) as ColumnDef<CloudUser, unknown>,

    // ── Created ─────────────────────────────────────────────────────────────
    columnHelper.accessor("createdDateTime", {
      header: "Created",
      meta: {
        displayName: "Created",
        filterMeta: {
          filterVariant: "date-range",
          includeNever: false,
        },
      },
      filterFn: dateRangeFilterFn as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {formatDate(row.original.createdDateTime)}
        </span>
      ),
    }) as ColumnDef<CloudUser, unknown>,

    // ── Last Sign-In ────────────────────────────────────────────────────────
    // Uses the MAX of interactive + non-interactive sign-ins for the headline
    // metric (accessor, sort, relative-time label) because that is what counts
    // as "active user" for lifecycle management — Microsoft's own inactive-user
    // detection uses the same rule. The tooltip still breaks both values out
    // separately so admins can see WHY the effective value is what it is,
    // which is important for guests whose recent signal is almost always
    // non-interactive (background Teams/Outlook token refresh).
    // undefined = unknown: sorted after every date ascending, never among
    // "Never". 1, not "last": table-core 8.21.3 answers 1 for two undefined
    // rows under "last", which scrambles a list where every row is unknown.
    columnHelper.accessor(
      (row) => (row.signInActivity === undefined ? undefined : getEffectiveLastSignIn(row.signInActivity)),
      {
        id: "lastSignIn",
        sortUndefined: 1,
        header: "Last Sign-In",
        meta: {
          displayName: "Last Sign-In",
          filterMeta: {
            filterVariant: "date-range",
            includeNever: true,
          },
        },
        // An unread row must not match "Never" (or any range).
        filterFn: knownOnly((u: CloudUser) => u.signInActivity !== undefined, lastSignInFilterFn) as FilterFnOption<CloudUser>,
        enableSorting: true,
        enableColumnFilter: true,
        sortingFn: (rowA, rowB) => {
          const a = getEffectiveLastSignIn(rowA.original.signInActivity);
          const b = getEffectiveLastSignIn(rowB.original.signInActivity);
          const aTime = a ? new Date(a).getTime() : 0;
          const bTime = b ? new Date(b).getTime() : 0;
          return aTime - bTime;
        },
        cell: ({ row }) => {
          const user = row.original;
          if (user.signInActivity === undefined) {
            return unknownWithReason(
              user.userStatus === "deleted"
                ? "Microsoft Graph keeps no sign-in activity for deleted users."
                : SIGN_IN_UNREADABLE,
            );
          }
          const effective = getEffectiveLastSignIn(user.signInActivity);
          // Inactivity highlighting — mirrors the App Registrations
          // "Last Usage" column. Amber from 45 days, red from 90 days
          // since the effective (interactive + non-interactive) sign-in.
          // A user who never signed in has days === null and stays muted.
          const days = daysSince(effective);
          const inactivityClass =
            days !== null && days >= 90
              ? "text-red-600 font-medium"
              : days !== null && days >= 45
                ? "text-amber-600 font-medium"
                : "text-muted-foreground";
          return (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className={`cursor-default text-sm ${inactivityClass}`}>
                  {formatRelativeTime(effective)}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <p>
                  Interactive:{" "}
                  {formatDate(user.signInActivity?.lastSignInDateTime)}
                </p>
                <p>
                  Non-interactive:{" "}
                  {formatDate(
                    user.signInActivity?.lastNonInteractiveSignInDateTime
                  )}
                </p>
              </TooltipContent>
            </Tooltip>
          );
        },
      }
    ) as ColumnDef<CloudUser, unknown>,

    // ── Manager ─────────────────────────────────────────────────────────────
    // undefined = unknown: sorted last, never among "no manager"
    columnHelper.accessor((row) => (row.manager === undefined ? undefined : (row.manager?.displayName ?? "")), {
      id: "manager",
      sortUndefined: "last",
      header: "Manager",
      meta: {
        displayName: "Manager",
        filterMeta: { filterVariant: "text-with-empty", emptyLabel: "No Manager" },
      },
      // An unknown manager must not match "No Manager" (or any text)
      filterFn: knownOnly(
        (u) => u.manager !== undefined,
        textWithEmptyFilterFn
      ) as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const user = row.original;
        if (user.manager === undefined) return unknownRelation(user);
        // Managed on-premises: shown, never edited here (ADR 0027)
        if (user.synced)
          return <span className="text-sm">{user.manager?.displayName ?? "--"}</span>;
        return (
          <UserReferencePopover
            mode="manager"
            targetUserId={user.id}
            targetUserName={user.displayName}
            current={user.manager ? [user.manager] : []}
            emptyLabel="--"
            onChange={(update) =>
              actions.onManagerChanged(user.id, update(user.manager ? [user.manager] : [])[0] ?? null)
            }
          />
        );
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── Sponsor ─────────────────────────────────────────────────────────────
    // Every sponsor's name, so the text filter matches any of them
    columnHelper.accessor((row) => row.sponsors?.map((s) => s.displayName).join("; "), {
      id: "sponsor",
      sortUndefined: "last",
      header: "Sponsor",
      meta: {
        displayName: "Sponsor",
        filterMeta: { filterVariant: "text-with-empty", emptyLabel: "No Sponsor" },
      },
      filterFn: knownOnly(
        (u) => u.sponsors !== undefined,
        textWithEmptyFilterFn
      ) as FilterFnOption<CloudUser>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const user = row.original;
        if (user.sponsors === undefined) return unknownRelation(user);
        // Sponsor is semantically scoped to guests. For non-guest accounts
        // without a sponsor, keep the static "--" placeholder — the popover
        // is still offered on non-guests that happen to have a sponsor set
        // so it can be cleared. A synced account is never edited here.
        if (user.synced)
          return <span className="text-sm">{user.sponsors.map((s) => s.displayName).join("; ") || "--"}</span>;
        if (user.userType !== "Guest" && user.sponsors.length === 0) {
          return <span className="text-xs text-muted-foreground">--</span>;
        }
        return (
          <UserReferencePopover
            mode="sponsor"
            targetUserId={user.id}
            targetUserName={user.displayName}
            current={user.sponsors}
            emptyLabel="No Sponsor"
            onChange={(update) => actions.onSponsorsChanged(user.id, update)}
          />
        );
      },
    }) as ColumnDef<CloudUser, unknown>,

    // ── Actions ─────────────────────────────────────────────────────────────
    columnHelper.display({
      id: "actions",
      enableSorting: false,
      enableColumnFilter: false,
      enableHiding: false,
      cell: ({ row }) => {
        const user = row.original;
        return (
          <UserActionsMenu
            user={user}
            onDisable={(id) =>
              actions.handleAction(
                () => actions.onDisable(id),
                `${user.displayName} disabled`
              )
            }
            onEnable={(id) =>
              actions.handleAction(
                () => actions.onEnable(id),
                `${user.displayName} enabled`
              )
            }
            onDelete={(id) =>
              actions.handleAction(
                () => actions.onDelete(id),
                `${user.displayName} deleted`
              )
            }
            onResendInvitation={(email) =>
              actions.handleAction(
                () => actions.onResendInvitation(email),
                `Invitation resent to ${email}`
              )
            }
            onRestore={(id) =>
              actions.handleAction(
                () => actions.onRestore(id),
                `${user.displayName} restored`
              )
            }
            onDisableAndNotify={actions.onDisableAndNotify}
            onDeleteAndNotify={actions.onDeleteAndNotify}
          />
        );
      },
    }) as ColumnDef<CloudUser, unknown>,
  ];
}

/**
 * Global filter function that searches across all user-visible fields.
 *
 * Replicates the original CloudUserTable cross-field search: display name,
 * UPN, given/surname, company, department, job title, mail, manager info,
 * sponsor info, user type, account category, invitation status, and
 * enabled/disabled status.
 */
export function makeCloudUserGlobalFilterFn(adminAccountSuffixes: string[] | null, roles: AdminRoles) {
  return function cloudUserGlobalFilterFn(
    row: Row<CloudUser>,
    _columnId: string,
    filterValue: string,
  ): boolean {
    if (!filterValue) return true;

    const lowerSearch = filterValue.toLowerCase();
    const user = row.original;
    const category = getAccountCategory(user, adminAccountSuffixes, roles);
  const inviteStatus = user.externalUserState ?? "";

  const searchableFields = [
    user.displayName,
    user.userPrincipalName,
    user.givenName ?? "",
    user.surname ?? "",
    user.companyName ?? "",
    user.department ?? "",
    user.jobTitle ?? "",
    user.mail ?? "",
    user.manager?.displayName ?? "",
    user.manager?.userPrincipalName ?? "",
    ...(user.sponsors ?? []).flatMap((s) => [s.displayName, s.userPrincipalName ?? ""]),
    user.userType,
    category,
    ...adminReasons(user, adminAccountSuffixes, roles),
    inviteStatus,
    // Allow searching "pending" / "accepted" as friendly terms
    inviteStatus === "PendingAcceptance" ? "pending" : "",
    inviteStatus === "Accepted" ? "accepted" : "",
    // Tri-state lifecycle status — search "deleted" to find recycle-bin
    // entries and "disabled" / "enabled" for the active states.
    user.userStatus,
  ];

    return searchableFields.some((field) =>
      field.toLowerCase().includes(lowerSearch)
    );
  };
}
