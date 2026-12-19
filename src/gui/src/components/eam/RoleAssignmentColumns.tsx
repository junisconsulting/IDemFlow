import { createColumnHelper } from "@tanstack/react-table";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { User, Users, Bot } from "lucide-react";
import { tierSortingFn } from "@/components/data-table";
import { TierBadge } from "@/components/tiering/TierBadge";
import { APP_TYPES } from "@/lib/apps/appType";
import {
  ASSIGNED_TO_LABEL,
  STATE_ORDER,
  assignedTo,
  scopeText,
  stateLabel,
  type AssignedTo,
} from "@/lib/tiering/roleAssignments";
import { PIM_NEEDS_P2, findingBadge } from "@/lib/tiering/roleAssignmentTasks";
import type { AssignmentState, EnrichedRoleAssignment } from "@/types/directoryRole";

const columnHelper = createColumnHelper<EnrichedRoleAssignment>();

/** Icon per principal kind */
const PRINCIPAL_ICON = { user: User, group: Users, servicePrincipal: Bot };

const APP_HINT = "An app identity holds the role. It applies without any sign-in.";
const appTypeHint = (type: (typeof APP_TYPES)[number]["value"]) => `${APP_HINT} ${APP_TYPES.find((t) => t.value === type)!.description}`;

/** What each "Assigned to" value means (spec role-assignment-state, decision 9; spec role-assignments-tasks, decision 24) */
const ASSIGNED_TO_HINT: Record<AssignedTo, string> = {
  user: "Role assigned to the account itself.",
  group: "Every member of this role-assignable group gets this assignment.",
  microsoft: appTypeHint("microsoft"),
  thirdParty: appTypeHint("thirdParty"),
  myOrg: appTypeHint("myOrg"),
  managedIdentity: appTypeHint("managedIdentity"),
  ownerUnknown: `${APP_HINT} The tenant that owns it could not be read, so it is not known whether Microsoft does.`,
  app: APP_HINT,
};

/**
 * What each "Assignment" value means (decisions 9, 18); Unknown names its own cause. PIM offers no
 * eligible assignment to a service principal (Microsoft Learn, 2026-12), so its Permanent says so;
 * without P2 there is no PIM at all (spec role-assignments-tasks, decision 15).
 */
function stateHint(state: AssignmentState, principalType: EnrichedRoleAssignment["principalType"], pimUnlicensed: boolean): string {
  switch (state.kind) {
    case "permanent":
      if (pimUnlicensed) return `Active at all times. ${PIM_NEEDS_P2}`;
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

/** The finding colours of the Assignment badge (decision 23): red for task 5, amber for tasks 6, 7 and 12. */
const FINDING_CLASS = {
  critical: "",
  warning: "border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300",
} as const;

/** A badge whose tooltip explains it; focusable, so the tooltip opens from the keyboard too. */
function HintBadge({
  label,
  hint,
  variant = "outline",
  className = "",
}: {
  label: string;
  hint: string;
  variant?: "outline" | "destructive" | "secondary";
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex">
          <Badge variant={variant} className={`text-xs ${className}`}>
            {label}
          </Badge>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** Column definitions for the role assignments table; `pimUnlicensed` words the Permanent hint (decision 15). */
export const roleAssignmentColumns = (pimUnlicensed: boolean) => [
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
    // "unclassified" and "unknown" select null and undefined (decision 11).
    filterFn: (row, _id, value: string) => {
      const tier = row.original.tier;
      return value === "unclassified" ? tier === null : value === "unknown" ? tier === undefined : tier === value;
    },
  }),

  // Assigned to
  columnHelper.accessor(assignedTo, {
    id: "assignedTo",
    header: "Assigned to",
    meta: { displayName: "Assigned to", description: "Who holds the role: a user, a group's members, or an app identity and its kind." },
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
      const { state, principalType, isBreakGlass } = row.original;
      const finding = findingBadge(row.original);
      return (
        <div className="flex items-center gap-1.5">
          <HintBadge
            label={stateLabel(state)}
            hint={stateHint(state, principalType, pimUnlicensed)}
            variant={finding === "critical" ? "destructive" : "outline"}
            className={finding ? FINDING_CLASS[finding] : ""}
          />
          {principalType === "user" && state.kind === "permanent" && isBreakGlass && (
            <HintBadge label="Break glass" hint={BREAK_GLASS_HINT} variant="secondary" />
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
    cell: ({ row }) => {
      // Names, never a raw id; an id only muted below an unreadable name (UX rule 1, decisions 20, 25).
      const { label, id } = scopeText(row.original);
      return (
        <div className="text-xs">
          <span className="text-muted-foreground">{label}</span>
          {id && row.original.scopeName === null && <div className="font-mono text-[11px] text-muted-foreground/70">{id}</div>}
        </div>
      );
    },
  }),
];
