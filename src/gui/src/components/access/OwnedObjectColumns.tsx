import { createColumnHelper } from "@tanstack/react-table";
import { ShieldAlert, CircleCheck, CircleSlash } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import { NO_TIERED_PERMISSIONS } from "@/lib/access/accessExport";
import type { OwnedObject, OwnedObjectStatus } from "@/types/access";

const columnHelper = createColumnHelper<OwnedObject>();

/**
 * Columns for the ownership sections.
 *
 * The page renders one section per object kind, so no set carries a Type column
 * — it would be constant in every table. Three sets rather than four:
 * applications and service principals show the same fields, groups and devices
 * each show their own (a group has a flavour, a device a platform).
 *
 * None of these is an AccessAssignment column set — ownership is not a role on
 * a scope, so role/via/state/tier would all be constants.
 */

const STATUS_CONFIG: Record<
  OwnedObjectStatus,
  { label: string; icon: typeof CircleCheck; className: string }
> = {
  enabled: {
    label: "Enabled",
    icon: CircleCheck,
    className: "text-emerald-600",
  },
  disabled: {
    label: "Disabled",
    icon: CircleSlash,
    className: "text-muted-foreground",
  },
};

/** Display name, with the client id underneath where there is one (UX rule 1). */
const objectColumn = columnHelper.accessor("displayName", {
  header: "Name",
  meta: { displayName: "Name" },
  cell: ({ getValue, row }) => (
    <div className="flex flex-col">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">{getValue()}</span>
        {/* Only surfaces for a non-default principal type, e.g. a managed
            identity — whose ownership means something different from an app's. */}
        {row.original.kind === "servicePrincipal" && row.original.detail && (
          <Badge variant="outline" className="text-xs">
            {row.original.detail}
          </Badge>
        )}
      </div>
      {row.original.appId && (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.appId}
        </span>
      )}
    </div>
  ),
});

/** The object's own free-text notes — often the only record of what an app is for. */
const notesColumn = columnHelper.accessor("notes", {
  header: "Notes",
  meta: { displayName: "Notes" },
  cell: ({ getValue }) => {
    const notes = getValue();
    if (!notes) return <span className="text-xs text-muted-foreground">—</span>;
    return (
      <span className="line-clamp-2 text-sm" title={notes}>
        {notes}
      </span>
    );
  },
});

const statusColumn = columnHelper.accessor("status", {
  header: "Status",
  meta: { displayName: "Status" },
  filterFn: "equals",
  cell: ({ getValue }) => {
    const status = getValue();
    if (!status) return <span className="text-xs text-muted-foreground">—</span>;
    const { label, icon: Icon, className } = STATUS_CONFIG[status];
    return (
      <div className="flex items-center gap-1.5">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${className}`} />
        <span className="text-sm">{label}</span>
      </div>
    );
  },
});

/**
 * What the underlying principal may DO. The reason list is the point: a bare
 * T0 badge with no stated cause is not actionable, and this is the column an
 * admin will act on. Null means nothing it holds is tiered (decision 75).
 */
const privilegeColumn = columnHelper.accessor("privilegeTier", {
  header: "App privilege",
  meta: { displayName: "App privilege" },
  filterFn: "equals",
  sortingFn: tierSortingFn,
  cell: ({ getValue, row }) => {
    const { privilegeReasons } = row.original;
    return (
      <div className="flex flex-col gap-1">
        {getValue() === null ? (
          <Badge variant="outline" className="w-fit text-xs">
            {NO_TIERED_PERMISSIONS}
          </Badge>
        ) : (
          <TierBadge tier={getValue()} className="w-fit" />
        )}
        {privilegeReasons && privilegeReasons.length > 0 && (
          <span
            className="text-xs text-muted-foreground"
            title={privilegeReasons.join(", ")}
          >
            {privilegeReasons.slice(0, 2).join(", ")}
            {privilegeReasons.length > 2 && ` +${privilegeReasons.length - 2}`}
          </span>
        )}
      </div>
    );
  },
});

/** Group flavour plus the one flag that is a privilege signal, not a description. */
const groupTypeColumn = columnHelper.accessor("detail", {
  header: "Group type",
  meta: { displayName: "Group type" },
  cell: ({ getValue, row }) => (
    <div className="flex items-center gap-2">
      {row.original.isAssignableToRole && (
        <Badge className="gap-1 border-red-300 bg-red-100 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-300">
          <ShieldAlert className="h-3 w-3" />
          Role-assignable
        </Badge>
      )}
      <span className="text-sm">{getValue() ?? "—"}</span>
    </div>
  ),
});

/** Operating system and how the device is joined. */
const platformColumn = columnHelper.accessor("detail", {
  header: "Platform",
  meta: { displayName: "Platform" },
  cell: ({ getValue }) => (
    <span className="text-sm">
      {getValue() ?? <span className="text-xs text-muted-foreground">—</span>}
    </span>
  ),
});

/**
 * App registrations and service principals share a column set: both carry
 * notes, a lifecycle state and the privilege of the underlying principal. They
 * are separate SECTIONS because their headers and rows differ, not their
 * columns.
 */
export const appObjectColumns = [
  objectColumn,
  notesColumn,
  statusColumn,
  privilegeColumn,
];

export const ownedGroupColumns = [objectColumn, groupTypeColumn];

export const ownedDeviceColumns = [objectColumn, platformColumn, statusColumn];
