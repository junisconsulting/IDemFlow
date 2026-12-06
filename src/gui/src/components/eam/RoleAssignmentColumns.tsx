import { createColumnHelper } from "@tanstack/react-table";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AlertTriangle, CircleHelp, User, Users, Bot } from "lucide-react";
import { tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import {
  ASSIGNED_TO_LABEL,
  STATE_ORDER,
  isStandingT0T1,
  stateLabel,
} from "@/lib/tiering/roleAssignments";
import type { AssignmentState, EnrichedRoleAssignment } from "@/types/directoryRole";

const columnHelper = createColumnHelper<EnrichedRoleAssignment>();

/** Icon per principal kind */
const PRINCIPAL_ICON = { user: User, group: Users, servicePrincipal: Bot };

/** What each "Assigned to" value means (spec role-assignment-state, decision 9) */
const ASSIGNED_TO_HINT: Record<EnrichedRoleAssignment["principalType"], string> = {
  user: "Role assigned to the account itself.",
  group: "Every member of this role-assignable group gets this assignment.",
  servicePrincipal: "An app identity holds the role. It applies without any sign-in.",
};

/**
 * What each "Assignment" value means (decisions 9, 18); Unknown names its own cause. PIM offers no
 * eligible assignment to a service principal (Microsoft Learn, 2026-12), so its Permanent says so.
 */
function stateHint(state: AssignmentState, principalType: EnrichedRoleAssignment["principalType"]): string {
  switch (state.kind) {
    case "permanent":
      return principalType === "servicePrincipal"
        ? "Active at all times. A service principal can't be made eligible in PIM; keep its role as small as possible."
        : "Active at all times. For a T0/T1 role, make it eligible in PIM instead.";
    case "until":
      return "Assigned in PIM for a limited time and active until then without activation.";
    case "activated":
      return "Eligible assignment, activated in PIM. It ends when the activation does.";
    case "eligible":
      return "Not active. It must be activated in PIM first.";
    case "unknown":
      return state.reason;
  }
}

const BREAK_GLASS_HINT = "Declared as break-glass account under CA governance. Permanent on purpose.";
const UNKNOWN_TIER_HINT = "Tier unknown: if this role is T0/T1, this assignment should be PIM-eligible";

/** A badge whose tooltip explains it; focusable, so the tooltip opens from the keyboard too. */
function HintBadge({
  label,
  hint,
  variant = "outline",
}: {
  label: string;
  hint: string;
  variant?: "outline" | "destructive" | "secondary";
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex">
          <Badge variant={variant} className="text-xs">
            {label}
          </Badge>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** Column definitions for the role assignments table */
export const roleAssignmentColumns = [
  // Principal
  columnHelper.accessor("principalDisplayName", {
    header: "Principal",
    meta: { displayName: "Principal" },
    cell: ({ getValue, row }) => {
      const MethodIcon = PRINCIPAL_ICON[row.original.principalType];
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

  // Assigned to
  columnHelper.accessor("principalType", {
    header: "Assigned to",
    meta: { displayName: "Assigned to", description: "Who holds the role: a user, a group's members, or an app identity." },
    cell: ({ getValue }) => <HintBadge label={ASSIGNED_TO_LABEL[getValue()]} hint={ASSIGNED_TO_HINT[getValue()]} />,
    filterFn: "equals",
  }),

  // Assignment: how the role is held
  columnHelper.accessor((row) => row.state.kind, {
    id: "state",
    header: "Assignment",
    meta: {
      displayName: "Assignment",
      description: "Whether the role is active all the time, for a limited time, or only after activation in PIM.",
    },
    sortingFn: (a, b) => STATE_ORDER[a.original.state.kind] - STATE_ORDER[b.original.state.kind],
    cell: ({ row }) => {
      const { state, principalType, tier, isBreakGlass } = row.original;
      const standing = isStandingT0T1(row.original);
      const mayBeStanding = state.kind === "permanent" || state.kind === "unknown";
      return (
        <div className="flex items-center gap-1.5">
          <HintBadge label={stateLabel(state)} hint={stateHint(state, principalType)} variant={standing ? "destructive" : "outline"} />
          {standing && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" aria-hidden />}
          {principalType === "user" && state.kind === "permanent" && isBreakGlass && (
            <HintBadge label="Break glass" hint={BREAK_GLASS_HINT} variant="secondary" />
          )}
          {/* An Unknown tier may be T0/T1, so a standing user assignment of it is never shown as fine. */}
          {principalType === "user" && tier === undefined && mayBeStanding && !isBreakGlass && (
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
