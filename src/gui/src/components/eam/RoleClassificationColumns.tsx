import { createColumnHelper } from "@tanstack/react-table";
import { ChevronDown, ChevronRight } from "lucide-react";
import { AzureLevelBadge, TierBadge } from "@/components/tiering/TierBadge";
import { basisText } from "@/lib/tiering/explanation";
import type { ApplicationPermissionEntry, AzureRoleEntry, EntraRoleEntry } from "@/lib/tiering/roleTiering";

/** The three lists of the tier data Role Classification shows, one tab each. */
export type TierKind = "entra" | "msgraph" | "azure";

/** One row of Role Classification: an Entra role, a Graph application permission or an Azure role. */
export type TierEntry = EntraRoleEntry | ApplicationPermissionEntry | AzureRoleEntry;

const columnHelper = createColumnHelper<TierEntry>();

/** The tier or level of a row as the filter compares it; "unclassified" for an entry without one. */
export function tierFilterValue(e: TierEntry): string {
  if ("level" in e) return e.level;
  return e.tier ?? "unclassified";
}

/**
 * Columns of one Role Classification tab: name, tier (Azure: level), the rule that decided it
 * (spec decision 5), and for Azure roles whether the role can take over an identity
 * (decision 34).
 */
export function getRoleClassificationColumns(kind: TierKind) {
  const columns = [
    columnHelper.display({
      id: "expand",
      cell: ({ row }) => (
        <button
          type="button"
          onClick={row.getToggleExpandedHandler()}
          className="p-1 text-muted-foreground hover:text-foreground"
          aria-label={row.getIsExpanded() ? "Collapse row" : "Expand row"}
        >
          {row.getIsExpanded() ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>
      ),
      size: 40,
    }),
    columnHelper.accessor("name", {
      header: kind === "msgraph" ? "Permission" : "Role",
      meta: { displayName: kind === "msgraph" ? "Permission" : "Role" },
      cell: ({ getValue }) => <span className="font-medium">{getValue()}</span>,
    }),
    columnHelper.accessor(tierFilterValue, {
      id: "tier",
      header: kind === "azure" ? "Level" : "Tier",
      meta: { displayName: kind === "azure" ? "Level" : "Tier" },
      cell: ({ row }) => {
        const e = row.original;
        return "level" in e ? <AzureLevelBadge level={e.level} /> : <TierBadge tier={e.tier} />;
      },
      filterFn: "equals",
    }),
    columnHelper.accessor((e) => basisText(e.explanation), {
      id: "basis",
      header: "Why",
      meta: { displayName: "Why" },
      cell: ({ getValue }) => <span className="text-xs text-muted-foreground">{getValue()}</span>,
    }),
  ];
  if (kind !== "azure") return columns;
  return [
    ...columns,
    columnHelper.accessor((e) => ("canTakeOverIdentity" in e && e.canTakeOverIdentity ? "Yes" : "No"), {
      id: "takeover",
      header: "Can take over an identity",
      meta: { displayName: "Can take over an identity" },
      cell: ({ getValue }) => <span className="text-xs">{getValue()}</span>,
    }),
  ];
}
