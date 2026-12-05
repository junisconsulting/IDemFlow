import { createColumnHelper } from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import { tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import {
  daysSince,
  formatRelativeTime,
  formatDateTime,
  getStalenessColorClass,
} from "@/lib/dateUtils";
import type { PimActiveAssignment } from "@/types/pim";

const columnHelper = createColumnHelper<PimActiveAssignment>();

/**
 * Looks up the last recorded PIM self-activation for a principal + role +
 * scope. Supplied by `usePimActivationHistory`. Returns an ISO date string
 * or `null` when nothing has been recorded yet.
 */
export type LastActivationLookup = (
  principalId: string,
  roleDefinitionId: string,
  directoryScopeId: string,
) => string | null;

/**
 * Build column definitions for the PIM active assignments table.
 *
 * @param getLastActivation  Lookup into the durable PIM activation history,
 *                           used to render the "Last Activation" column
 */
export function getPimAssignmentColumns(getLastActivation: LastActivationLookup) {
  return [
    columnHelper.accessor("principalDisplayName", {
      header: "Principal",
      meta: { displayName: "Principal" },
      cell: ({ getValue }) => (
        <span className="font-medium text-sm">{getValue() ?? "Unknown"}</span>
      ),
    }),

    columnHelper.accessor("roleDisplayName", {
      header: "Role",
      meta: { displayName: "Role" },
      cell: ({ getValue }) => (
        <span className="text-sm">{getValue() ?? "Unknown"}</span>
      ),
    }),

    // Tier from the tier data by role definition id (= template id for built-in
    // roles; custom roles are Unclassified)
    columnHelper.accessor((row) => entraRoleTier(row.roleDefinitionId), {
      id: "tier",
      header: "Tier",
      meta: { displayName: "Tier" },
      sortingFn: tierSortingFn,
      cell: ({ getValue }) => <TierBadge tier={getValue()} />,
      filterFn: "equals",
    }),

    columnHelper.accessor("assignmentType", {
      header: "Type",
      meta: { displayName: "Type" },
      cell: ({ getValue }) => {
        const type = getValue();
        return type === "Activated" ? (
          <Badge className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 text-xs">
            Activated
          </Badge>
        ) : (
          <Badge variant="outline" className="text-xs">
            Permanent
          </Badge>
        );
      },
      filterFn: "equals",
    }),

    columnHelper.accessor("directoryScopeId", {
      header: "Scope",
      meta: { displayName: "Scope" },
      cell: ({ getValue }) => {
        const scope = getValue();
        return (
          <span className="text-xs text-muted-foreground font-mono">
            {scope === "/" ? "Tenant-wide" : scope}
          </span>
        );
      },
    }),

    // Expiration
    columnHelper.accessor(
      (row) => row.endDateTime ?? null,
      {
        id: "expiration",
        header: "Expires",
        meta: { displayName: "Expires" },
        cell: ({ getValue, row }) => {
          const end = getValue();
          if (row.original.assignmentType === "Assigned" && !end) {
            return (
              <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
                Never (permanent)
              </span>
            );
          }
          if (!end) return <span className="text-xs text-muted-foreground">—</span>;
          return (
            <span className="text-xs text-muted-foreground">
              {new Date(end).toLocaleString()}
            </span>
          );
        },
      }
    ),

    // Last Activation — when this principal last self-activated this role
    // via PIM. Sourced from the durable activation history (see
    // usePimActivationHistory), since Graph itself only retains ~30 days.
    // Coloured amber after 90 days / red after 180 days, matching the
    // App Registration "Last Usage" staleness signal — a role nobody has
    // activated in months is a candidate for removal.
    columnHelper.accessor(
      (row) =>
        getLastActivation(
          row.principalId,
          row.roleDefinitionId,
          row.directoryScopeId,
        ) ?? undefined,
      {
        id: "lastActivation",
        header: "Last Activation",
        meta: { displayName: "Last Activation" },
        // Sort newest-first by default; nulls (never recorded) sink last.
        sortUndefined: "last",
        cell: ({ getValue }) => {
          const iso = getValue();
          const days = daysSince(iso);
          return (
            <span
              className={`text-xs ${getStalenessColorClass(days)}`}
              title={
                iso
                  ? `Last activated: ${formatDateTime(iso)}`
                  : "No PIM activation recorded yet — history builds up over time"
              }
            >
              {iso ? formatRelativeTime(iso) : "—"}
            </span>
          );
        },
      }
    ),
  ];
}
