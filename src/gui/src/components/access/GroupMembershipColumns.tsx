import { createColumnHelper } from "@tanstack/react-table";
import { ShieldAlert, RefreshCw, Server, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { getEntraGroupUrl } from "@/lib/urls";
import type { GroupMembership } from "@/types/access";

const columnHelper = createColumnHelper<GroupMembership>();

/**
 * Columns for the group-memberships section — a two-column, non-role list,
 * mirroring `ownedGroupColumns`. Not an AccessAssignment column set: a
 * membership is not a role on a scope, so role/via/state/tier would be
 * constants.
 */

// Cell renderers are exported so the user-vs-user comparison table
// (ComparisonColumns) renders the group name and type badges the same way as
// this single-user table — one source of truth, no drift.

/** The group name, linking out to its overview blade — never a bare GUID (UX rule 1). */
export function renderGroupNameLink(g: GroupMembership) {
  return (
    <a
      href={getEntraGroupUrl(g.id)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 text-sm font-medium underline-offset-2 hover:underline"
    >
      {g.displayName}
      <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
    </a>
  );
}

/**
 * Category plus the signals that change how a membership must be read:
 * role-assignable (a privilege in its own right), dynamic (rule-based, cannot be
 * removed by hand) and on-prem synced (not manageable in the cloud portal).
 */
export function renderGroupTypeBadges(g: GroupMembership) {
  const { isAssignableToRole, isDynamic, isOnPremSynced, category } = g;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {isAssignableToRole && (
        <Badge className="gap-1 border-red-300 bg-red-100 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-300">
          <ShieldAlert className="h-3 w-3" />
          Role-assignable
        </Badge>
      )}
      {isDynamic && (
        <Badge variant="outline" className="gap-1 text-xs">
          <RefreshCw className="h-3 w-3" />
          Dynamic
        </Badge>
      )}
      {isOnPremSynced && (
        <Badge variant="outline" className="gap-1 text-xs">
          <Server className="h-3 w-3" />
          On-prem
        </Badge>
      )}
      <span className="text-sm">{category}</span>
    </div>
  );
}

/** The group name, linking out to its overview blade — never a bare GUID (UX rule 1). */
const nameColumn = columnHelper.accessor("displayName", {
  header: "Group",
  meta: { displayName: "Group" },
  cell: ({ row }) => renderGroupNameLink(row.original),
});

/** Category plus the role-assignable / dynamic / on-prem signals. */
const typeColumn = columnHelper.accessor("category", {
  header: "Type",
  meta: { displayName: "Type" },
  cell: ({ row }) => renderGroupTypeBadges(row.original),
});

export const groupMembershipColumns = [nameColumn, typeColumn];
