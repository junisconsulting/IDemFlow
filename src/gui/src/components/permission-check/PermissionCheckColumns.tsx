import { createColumnHelper } from "@tanstack/react-table";
import type { FilterFn } from "@tanstack/react-table";
import { Link } from "react-router-dom";
import { Globe, HelpCircle, Info, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PrincipalKindBadge } from "@/components/access/PrincipalBadge";
import { enumFilterFn, optionsFrom, tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import { tierText } from "@/lib/tiers";
import {
  HOLDER_KIND_LABEL,
  RIGHT_TYPE_LABEL,
  onBehalfOfLabel,
  pathExplanation,
  pathLabel,
  scopeLabel,
} from "@/lib/access/permissionCheck";
import type { CsvColumn } from "@/lib/csv-export";
import type { Holder, PermissionCheckRow } from "@/types/permissionCheck";

const columnHelper = createColumnHelper<PermissionCheckRow>();

const FLAG_LABEL = { microsoft: "Microsoft", disabled: "Disabled" } as const;

/** The flags a holder carries, as their labels. */
function flagsOf(holder: Holder): string[] {
  const flags: string[] = [];
  if (holder.isMicrosoft) flags.push(FLAG_LABEL.microsoft);
  if (holder.isDisabled) flags.push(FLAG_LABEL.disabled);
  return flags;
}

/** Kind badge — the analyzer's for the three identity kinds, local ones for groups and unknowns. */
function HolderKindBadge({ holder }: { holder: Holder }) {
  if (holder.kind === "group" || holder.kind === "unknown") {
    const Icon = holder.kind === "group" ? Users : HelpCircle;
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:border-sky-800 dark:bg-sky-900/30 dark:text-sky-300">
        <Icon className="h-3 w-3" />
        {HOLDER_KIND_LABEL[holder.kind]}
      </span>
    );
  }
  return <PrincipalKindBadge kind={holder.kind} />;
}

/**
 * Columns of the Permission Check result.
 *
 * Holders link into the Access Analyzer, where everything else they hold is
 * resolved. Groups do not — as on Tiering → Role Assignments: the analyzer answers
 * what an identity holds, and a group is a path to that, not an identity.
 */
export const permissionCheckColumns = [
  columnHelper.accessor((r) => r.holder.displayName, {
    id: "holder",
    header: "Holder",
    meta: { displayName: "Holder" },
    sortingFn: "text",
    cell: ({ row }) => {
      const { holder } = row.original;
      const linkable = holder.kind !== "group" && holder.kind !== "unknown";
      return (
        <div className="flex min-w-0 flex-col">
          <div className="flex items-center gap-2">
            {linkable ? (
              <Link to={`/access?principal=${holder.id}`} className="text-sm font-medium text-primary hover:underline">
                {holder.displayName}
              </Link>
            ) : (
              <span className="text-sm font-medium">{holder.displayName}</span>
            )}
            <HolderKindBadge holder={holder} />
          </div>
          {holder.subtitle && (
            <span className="truncate font-mono text-xs text-muted-foreground">{holder.subtitle}</span>
          )}
        </div>
      );
    },
  }),

  columnHelper.accessor("right", {
    header: "Right",
    meta: { displayName: "Right" },
    cell: ({ getValue }) => <span className="font-mono text-sm">{getValue()}</span>,
  }),

  columnHelper.accessor((r) => RIGHT_TYPE_LABEL[r.rightType], {
    id: "type",
    header: "Type",
    filterFn: enumFilterFn,
    meta: {
      displayName: "Type",
      filterMeta: { filterVariant: "enum" as const, options: optionsFrom(RIGHT_TYPE_LABEL) },
    },
    cell: ({ getValue }) => <span className="text-sm">{getValue()}</span>,
  }),

  // The path explains itself: an owner does not hold the right but can take it,
  // which a bare "Owner of …" next to a permission does not say. The trigger is
  // the button Radix renders, so the sentence is reachable by keyboard too.
  columnHelper.accessor((r) => pathLabel(r), {
    id: "path",
    header: "Path",
    meta: { displayName: "Path" },
    cell: ({ row, getValue }) => {
      const explanation = pathExplanation(row.original);
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm">{getValue()}</span>
          {explanation && (
            <Tooltip>
              {row.original.relation === "owner" ? (
                <TooltipTrigger className="inline-flex cursor-help items-center rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
                  Control path
                </TooltipTrigger>
              ) : (
                <TooltipTrigger aria-label="What this path means" className="cursor-help text-muted-foreground hover:text-foreground">
                  <Info className="h-3.5 w-3.5" />
                </TooltipTrigger>
              )}
              <TooltipContent className="max-w-xs">{explanation}</TooltipContent>
            </Tooltip>
          )}
        </div>
      );
    },
  }),

  columnHelper.accessor((r) => onBehalfOfLabel(r.onBehalfOf), {
    id: "onBehalfOf",
    header: "On behalf of",
    meta: { displayName: "On behalf of" },
    cell: ({ row, getValue }) => {
      const behalf = row.original.onBehalfOf;
      if (!behalf) return <span className="text-sm text-muted-foreground">—</span>;
      if (behalf.kind === "allUsers") {
        return (
          <Badge className="border-amber-300 bg-amber-100 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
            <Globe className="mr-1 h-3 w-3" />
            All users
          </Badge>
        );
      }
      return (
        <div className="flex flex-col">
          <span className="text-sm">{getValue()}</span>
          {behalf.userPrincipalName && behalf.userPrincipalName !== getValue() && (
            <span className="font-mono text-xs text-muted-foreground">{behalf.userPrincipalName}</span>
          )}
        </div>
      );
    },
  }),

  columnHelper.accessor((r) => scopeLabel(r.scope), {
    id: "scope",
    header: "Scope",
    meta: { displayName: "Scope" },
    cell: ({ getValue }) => (
      <span className={getValue() ? "text-sm" : "text-sm text-muted-foreground"}>{getValue() || "—"}</span>
    ),
  }),

  columnHelper.accessor("tier", {
    header: "Tier",
    meta: { displayName: "Tier" },
    sortingFn: tierSortingFn,
    cell: ({ getValue }) => <TierBadge tier={getValue()} />,
  }),

  columnHelper.accessor((r) => flagsOf(r.holder).join(", "), {
    id: "flags",
    header: "Flags",
    enableSorting: false,
    filterFn: ((row, _columnId, filterValue: string[]) =>
      !filterValue?.length || filterValue.some((f) => flagsOf(row.original.holder).includes(f))) as FilterFn<PermissionCheckRow>,
    meta: {
      displayName: "Flags",
      filterMeta: { filterVariant: "enum" as const, options: optionsFrom(FLAG_LABEL) },
    },
    cell: ({ row }) => (
      <div className="flex flex-wrap gap-1">
        {flagsOf(row.original.holder).map((flag) => (
          <Badge key={flag} variant="outline" className="text-xs">
            {flag}
          </Badge>
        ))}
      </div>
    ),
  }),
];

/** Search box: holder, right, path and the object the path runs through. */
export const permissionCheckGlobalFilter: FilterFn<PermissionCheckRow> = (row, _columnId, value: string) => {
  const needle = value.toLowerCase();
  const r = row.original;
  return [r.holder.displayName, r.holder.subtitle, r.right, pathLabel(r), r.via?.displayName]
    .some((text) => text?.toLowerCase().includes(needle));
};

/** Unknown is never "none": a field that was not read says so. */
const UNKNOWN = "(unknown)";

function flagCell(holder: Holder, flag: boolean): string {
  if (holder.kind === "unknown") return UNKNOWN;
  if (holder.kind === "servicePrincipal" || holder.kind === "managedIdentity") return flag ? "Yes" : "No";
  return "";
}

/** CSV columns — the same labels as the table (single source in lib/access/permissionCheck). */
export const permissionCheckCsvColumns: CsvColumn<PermissionCheckRow>[] = [
  { header: "Holder", accessor: (r) => r.holder.displayName },
  { header: "Holder type", accessor: (r) => (r.holder.kind === "unknown" ? UNKNOWN : HOLDER_KIND_LABEL[r.holder.kind]) },
  {
    header: "UPN / App ID",
    accessor: (r) => r.holder.subtitle ?? (r.holder.kind === "unknown" ? UNKNOWN : ""),
  },
  { header: "Object ID", accessor: (r) => r.holder.id },
  { header: "Right", accessor: (r) => r.right },
  { header: "Type", accessor: (r) => RIGHT_TYPE_LABEL[r.rightType] },
  { header: "Path", accessor: (r) => pathLabel(r) },
  {
    header: "On behalf of",
    accessor: (r) =>
      r.onBehalfOf?.kind === "user" && r.onBehalfOf.userPrincipalName
        ? r.onBehalfOf.userPrincipalName
        : onBehalfOfLabel(r.onBehalfOf),
  },
  { header: "Scope", accessor: (r) => scopeLabel(r.scope) },
  { header: "Tier", accessor: (r) => tierText(r.tier) },
  { header: "Microsoft", accessor: (r) => flagCell(r.holder, r.holder.isMicrosoft) },
  { header: "Disabled", accessor: (r) => flagCell(r.holder, r.holder.isDisabled) },
];
