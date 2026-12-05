import { createColumnHelper } from "@tanstack/react-table";
import { Check } from "lucide-react";
import {
  assignmentTierRank,
  renderRoleCell,
  renderViaCell,
  renderScopeCell,
  renderStateBadge,
  renderTierCell,
} from "@/components/access/AccessColumns";
import { TierBadge } from "@/components/tiering/TierBadge";
import { assignmentTierText } from "@/lib/access/accessExport";
import { tierSortingFn } from "@/components/data-table/sortingFns";
import {
  renderGroupNameLink,
  renderGroupTypeBadges,
} from "@/components/access/GroupMembershipColumns";
import type {
  AccessComparisonRow,
  DiffStatus,
  MembershipComparisonRow,
  PermissionComparisonRow,
} from "@/lib/access/compareAccess";

/**
 * Columns for the user-vs-user comparison tables. Two factories (they need the
 * two people's display names for the per-person column headers). Role / via /
 * scope / tier and the group cells are rendered through the exact helpers the
 * single-user tables use, so the two views cannot drift; each person then gets
 * one column showing their own state (or absence).
 */

/** The row's representative assignment — the non-null side; identity fixes the shared fields. */
function rep(row: AccessComparisonRow) {
  return (row.a ?? row.b)!;
}

/** "This person does not hold it." */
function Absent() {
  return <span className="text-muted-foreground">—</span>;
}

/** "This person holds it" — for the presence-only membership columns. */
function Present() {
  return <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
}

/**
 * Per-row tint by diff status, for DataTable's `getRowClassName`. A left border
 * carries the signal so the row stays legible: only-A rose, only-B emerald,
 * changed amber, both untinted.
 */
export function comparisonRowClass(status: DiffStatus): string | undefined {
  switch (status) {
    case "only-a":
      return "border-l-2 border-l-rose-400 bg-rose-50/50 dark:bg-rose-950/20";
    case "only-b":
      return "border-l-2 border-l-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20";
    case "changed":
      return "border-l-2 border-l-amber-400 bg-amber-50/50 dark:bg-amber-950/20";
    default:
      return undefined;
  }
}

/** Role-plane comparison columns: shared identity + one state column per person. */
export function accessComparisonColumns(nameA: string, nameB: string) {
  const col = createColumnHelper<AccessComparisonRow>();
  return [
    col.accessor((row) => rep(row).roleName, {
      id: "role",
      header: "Role",
      meta: { displayName: "Role" },
      cell: ({ row }) => renderRoleCell(rep(row.original)),
    }),
    col.accessor((row) => rep(row).via.kind, {
      id: "via",
      header: "Via",
      meta: { displayName: "Via" },
      cell: ({ row }) => renderViaCell(rep(row.original)),
    }),
    col.accessor((row) => rep(row).scopeLevel, {
      id: "scope",
      header: "Scope",
      meta: { displayName: "Scope" },
      cell: ({ row }) => renderScopeCell(rep(row.original)),
    }),
    col.accessor((row) => row.a?.state ?? "", {
      id: "personA",
      header: nameA,
      meta: { displayName: nameA },
      cell: ({ row }) =>
        row.original.a ? renderStateBadge(row.original.a) : <Absent />,
    }),
    col.accessor((row) => row.b?.state ?? "", {
      id: "personB",
      header: nameB,
      meta: { displayName: nameB },
      cell: ({ row }) =>
        row.original.b ? renderStateBadge(row.original.b) : <Absent />,
    }),
    col.accessor((row) => assignmentTierText(rep(row)), {
      id: "tier",
      header: "Tier",
      meta: { displayName: "Tier" },
      sortingFn: (a, b) => assignmentTierRank(rep(a.original)) - assignmentTierRank(rep(b.original)),
      cell: ({ row }) => renderTierCell(rep(row.original)),
    }),
  ];
}

/** Membership comparison columns: group + type, then a presence tick per person. */
export function membershipComparisonColumns(nameA: string, nameB: string) {
  const col = createColumnHelper<MembershipComparisonRow>();
  return [
    col.accessor((row) => row.group.displayName, {
      id: "group",
      header: "Group",
      meta: { displayName: "Group" },
      cell: ({ row }) => renderGroupNameLink(row.original.group),
    }),
    col.accessor((row) => row.group.category, {
      id: "type",
      header: "Type",
      meta: { displayName: "Type" },
      cell: ({ row }) => renderGroupTypeBadges(row.original.group),
    }),
    col.accessor((row) => row.inA, {
      id: "personA",
      header: nameA,
      meta: { displayName: nameA },
      cell: ({ row }) => (row.original.inA ? <Present /> : <Absent />),
    }),
    col.accessor((row) => row.inB, {
      id: "personB",
      header: nameB,
      meta: { displayName: nameB },
      cell: ({ row }) => (row.original.inB ? <Present /> : <Absent />),
    }),
  ];
}

/**
 * API-permission comparison columns.
 *
 * Each side shows its own CONSENT breadth rather than a bare tick: two
 * applications can both hold a delegated permission while one has it
 * tenant-wide and the other only per user, and that difference in exposure is
 * the point of comparing them. For an application permission there is no
 * breadth to differ on, so a tick is all it can say.
 */
export function permissionComparisonColumns(nameA: string, nameB: string) {
  const col = createColumnHelper<PermissionComparisonRow>();
  const repP = (row: PermissionComparisonRow) => (row.a ?? row.b)!;
  const breadth = (p: PermissionComparisonRow["a"]) => {
    if (!p) return <Absent />;
    if (p.permissionType === "application") return <Present />;
    if (p.consentType === "AllPrincipals")
      return <span className="text-xs">Tenant-wide</span>;
    const n = p.userCount ?? 0;
    return <span className="text-xs">{n === 1 ? "1 user" : `${n} users`}</span>;
  };

  return [
    col.accessor((row) => repP(row).permission, {
      id: "permission",
      header: "Permission",
      meta: { displayName: "Permission" },
      cell: ({ row }) => (
        <span className="font-mono text-sm font-medium">
          {repP(row.original).permission}
        </span>
      ),
    }),
    col.accessor((row) => repP(row).permissionType, {
      id: "type",
      header: "Type",
      meta: { displayName: "Type" },
      cell: ({ row }) => (
        <span className="text-sm">
          {repP(row.original).permissionType === "application"
            ? "Application"
            : "Delegated"}
        </span>
      ),
    }),
    col.accessor((row) => repP(row).resourceDisplayName, {
      id: "api",
      header: "API",
      meta: { displayName: "API" },
      cell: ({ row }) => (
        <span className="text-sm">{repP(row.original).resourceDisplayName}</span>
      ),
    }),
    col.accessor((row) => repP(row).tier, {
      id: "tier",
      header: "Tier",
      meta: { displayName: "Tier" },
      sortingFn: tierSortingFn,
      cell: ({ row }) => <TierBadge tier={repP(row.original).tier} />,
    }),
    col.display({
      id: "sideA",
      header: nameA,
      meta: { displayName: nameA },
      cell: ({ row }) => breadth(row.original.a),
    }),
    col.display({
      id: "sideB",
      header: nameB,
      meta: { displayName: nameB },
      cell: ({ row }) => breadth(row.original.b),
    }),
  ];
}
