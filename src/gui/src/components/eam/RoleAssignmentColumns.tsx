import { createColumnHelper } from "@tanstack/react-table";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, CircleHelp, User, Users, Bot } from "lucide-react";
import { tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

const columnHelper = createColumnHelper<EnrichedRoleAssignment>();

/** Icon and label for each assignment method */
const METHOD_CONFIG = {
  "direct-user": { icon: User, label: "Direct User", variant: "destructive" as const },
  "via-group": { icon: Users, label: "Via Group", variant: "outline" as const },
  "service-principal": { icon: Bot, label: "Service Principal", variant: "secondary" as const },
};

const UNKNOWN_TIER_HINT = "Tier unknown: this direct assignment may be an anti-pattern";

/** Column definitions for the role assignments table */
export const roleAssignmentColumns = [
  // Principal
  columnHelper.accessor("principalDisplayName", {
    header: "Principal",
    meta: { displayName: "Principal" },
    cell: ({ getValue, row }) => {
      const method = row.original.assignmentMethod;
      const MethodIcon = METHOD_CONFIG[method].icon;
      const name = getValue() ?? row.original.principalId;
      // Users and service principals link into the Access Analyzer, where the
      // full direct/indirect + scope breakdown is resolved on demand. Groups
      // do not: the analyzer answers "what does this identity hold", and a
      // group is a path to that, not an identity that holds anything itself.
      const isAnalyzable =
        row.original.principalType === "user" ||
        row.original.principalType === "servicePrincipal";
      return (
        <div className="flex items-center gap-2">
          <MethodIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {isAnalyzable ? (
            <Link
              to={`/access?principal=${row.original.principalId}`}
              className="text-sm font-medium text-primary hover:underline"
            >
              {name}
            </Link>
          ) : (
            <span className="text-sm font-medium">{name}</span>
          )}
          {row.original.isManagedGroup && (
            <Badge variant="outline" className="text-xs font-mono">
              grp-*
            </Badge>
          )}
        </div>
      );
    },
  }),

  // Role
  columnHelper.accessor("roleDisplayName", {
    header: "Role",
    meta: { displayName: "Role" },
    cell: ({ getValue, row }) => (
      <span className="text-sm">
        {getValue() ?? row.original.roleDefinitionId}
      </span>
    ),
  }),

  // Tier
  columnHelper.accessor("tier", {
    header: "Tier",
    meta: { displayName: "Tier" },
    sortingFn: tierSortingFn,
    sortUndefined: 1,
    cell: ({ getValue }) => <TierBadge tier={getValue()} />,
    filterFn: "equals",
  }),

  // Assignment Method
  columnHelper.accessor("assignmentMethod", {
    header: "Method",
    meta: { displayName: "Method" },
    cell: ({ getValue, row }) => {
      const method = getValue();
      const config = METHOD_CONFIG[method];
      const isAntiPattern =
        method === "direct-user" &&
        (row.original.tier === "t0" || row.original.tier === "t1");

      return (
        <div className="flex items-center gap-1.5">
          <Badge variant={config.variant} className="text-xs">
            {config.label}
          </Badge>
          {isAntiPattern && (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
          )}
          {/* An Unknown tier may be T0/T1, so its direct assignment is never shown as fine. */}
          {method === "direct-user" && row.original.tier === undefined && (
            <span role="img" title={UNKNOWN_TIER_HINT} aria-label={UNKNOWN_TIER_HINT}>
              <CircleHelp className="h-3.5 w-3.5 text-muted-foreground" />
            </span>
          )}
        </div>
      );
    },
    filterFn: "equals",
  }),

  // Scope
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
];
