import { createColumnHelper } from "@tanstack/react-table";
import { Globe, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import type { AppPermissionGrant } from "@/types/access";

const columnHelper = createColumnHelper<AppPermissionGrant>();

/** Permission value, e.g. "Mail.Read" — the identifier admins recognise. */
const permissionColumn = columnHelper.accessor("permission", {
  header: "Permission",
  meta: { displayName: "Permission" },
  cell: ({ getValue }) => (
    <span className="font-mono text-sm font-medium">{getValue()}</span>
  ),
});

/**
 * The resource application the permission is ON. Its client id goes underneath
 * as muted text rather than beside the name: two applications can share a
 * display name, and the id is what tells them apart (UX rule 1).
 */
const resourceColumn = columnHelper.accessor("resourceDisplayName", {
  header: "API",
  meta: { displayName: "API" },
  cell: ({ getValue, row }) => (
    <div className="flex flex-col">
      <span className="text-sm">{getValue()}</span>
      {row.original.resourceAppId && (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.resourceAppId}
        </span>
      )}
    </div>
  ),
});

/**
 * Columns for the Application permissions section.
 *
 * No Via, State or Scope column: an application permission cannot be inherited
 * through a group, has no PIM lifecycle and is always tenant-wide, so all three
 * would be constant in every row.
 */
export const appPermissionColumns = [
  permissionColumn,
  resourceColumn,
  columnHelper.accessor("tier", {
    header: "Tier",
    meta: { displayName: "Tier" },
    sortingFn: tierSortingFn,
    cell: ({ getValue }) => <TierBadge tier={getValue()} />,
  }),
];

/**
 * Columns for the Delegated permissions section.
 *
 * Tier is replaced by the consent column: what matters about a delegated
 * permission is not how dangerous the name sounds but WHO it applies to —
 * everyone in the tenant, or the handful of users who clicked through a consent
 * prompt themselves.
 */
export const delegatedGrantColumns = [
  permissionColumn,
  resourceColumn,
  columnHelper.accessor("consentType", {
    header: "Consented for",
    meta: { displayName: "Consented for" },
    cell: ({ getValue, row }) => {
      if (getValue() === "AllPrincipals") {
        return (
          <Badge className="border-amber-300 bg-amber-100 text-amber-900 text-xs dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
            <Globe className="mr-1 h-3 w-3" />
            Every user in the tenant
          </Badge>
        );
      }
      const count = row.original.userCount ?? 0;
      return (
        <Badge variant="outline" className="text-xs">
          <UserCheck className="mr-1 h-3 w-3" />
          {count === 1 ? "1 user" : `${count} users`}
        </Badge>
      );
    },
  }),
];
