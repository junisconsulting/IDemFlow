import { createColumnHelper } from "@tanstack/react-table";
import { User, Users, ShieldCheck, Clock, CircleDashed } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { AzureLevelBadge, TierBadge } from "@/components/tiering/TierBadge";
import { azureRoleLevel } from "@/lib/tiering/roleTiering";
import { azureLevelRank, tierRank } from "@/lib/tiers";
import { SCOPE_LABEL } from "@/lib/access/accessLabels";
import { assignmentTierText, stateText } from "@/lib/access/accessExport";
import { isAccessPolicyRow } from "@/lib/access/keyVaultAccess";
import type { AccessAssignment, AccessState } from "@/types/access";

const columnHelper = createColumnHelper<AccessAssignment>();

/** Badge styling + icon per assignment state (label from the shared map). */
const STATE_CONFIG: Record<
  AccessState,
  { className: string; icon: typeof ShieldCheck }
> = {
  "active-permanent": {
    className:
      "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700",
    icon: ShieldCheck,
  },
  "active-pim": {
    className:
      "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700",
    icon: Clock,
  },
  eligible: {
    className: "bg-muted text-muted-foreground border-border",
    icon: CircleDashed,
  },
};

// Cell renderers are exported so the user-vs-user comparison table
// (ComparisonColumns) renders role / via / scope / state / tier exactly the same
// way as this single-user table — one source of truth, no drift.

/**
 * Role name, with the role id as fallback, and a muted second line where the
 * name does not say what the role grants (Exchange application RBAC only).
 */
export function renderRoleCell(a: AccessAssignment) {
  return (
    <div className="flex flex-col">
      <span className="text-sm font-medium">{a.roleName || a.roleId}</span>
      {a.roleDetail && (
        <span className="text-xs text-muted-foreground">{a.roleDetail}</span>
      )}
    </div>
  );
}

/** How the role is held: direct on the user, or inherited via a group. */
export function renderViaCell(a: AccessAssignment) {
  const via = a.via;
  if (via.kind === "direct") {
    return (
      <div className="flex items-center gap-1.5">
        <User className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-sm">Direct</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="text-sm">via {via.groupName}</span>
    </div>
  );
}

/** Scope: a level badge + the resolved name (id as muted fallback — UX rule 1). */
export function renderScopeCell(a: AccessAssignment) {
  const { scopeLevel: level, scopeName, scopeId, scopeUrl } = a;
  return (
    <div className="flex items-center gap-2">
      <Badge variant="outline" className="text-xs">
        {SCOPE_LABEL[level]}
      </Badge>
      {level !== "tenant" &&
        // A scope with an address is worth opening — a SharePoint site or
        // Fabric workspace id is unreadable, so the name carries the link
        // rather than sitting next to a GUID (UX rule 1).
        (scopeUrl ? (
          <a
            href={scopeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {scopeName ?? scopeUrl}
          </a>
        ) : (
          <span className="text-xs text-muted-foreground">
            {scopeName ?? <span className="font-mono">{scopeId}</span>}
          </span>
        ))}
    </div>
  );
}

/**
 * State badge: active (permanent) vs active (PIM) vs eligible. The label comes
 * from `stateText`, so an Azure row reads "Active" here and in the exports.
 */
export function renderStateBadge(a: AccessAssignment) {
  const config = STATE_CONFIG[a.state];
  const Icon = config.icon;
  return (
    <Badge className={`${config.className} gap-1 text-xs`}>
      <Icon className="h-3 w-3" />
      {stateText(a)}
    </Badge>
  );
}

/**
 * The Tier cell of a role row: T0–T2 for Entra roles, IDemFlow's three Azure
 * levels for Azure roles (read from the role definition id, never mapped onto T0–T2),
 * and "—" for Key Vault access policies, which are not roles. The exports write
 * the same text through `assignmentTierText`.
 */
export function renderTierCell(a: AccessAssignment) {
  if (a.plane !== "azure") return <TierBadge tier={a.tier} />;
  if (isAccessPolicyRow(a))
    return (
      <span className="text-muted-foreground" title="A Key Vault access policy is not an Azure role, so it has no Azure level.">
        —
      </span>
    );
  return <AzureLevelBadge level={azureRoleLevel(a.roleId)} />;
}

/**
 * Sort rank of a role row's tier, by privilege on its plane's own scale (decision 95);
 * a Key Vault access policy, which has no tier, sorts last.
 */
export function assignmentTierRank(a: AccessAssignment): number {
  if (a.plane !== "azure") return tierRank(a.tier);
  return isAccessPolicyRow(a) ? Number.MAX_SAFE_INTEGER : azureLevelRank(azureRoleLevel(a.roleId));
}

/** Columns for the per-user Entra access table. */
export const accessColumns = [
  // Role
  columnHelper.accessor("roleName", {
    header: "Role",
    meta: { displayName: "Role" },
    cell: ({ row }) => renderRoleCell(row.original),
  }),

  // How the role is held: direct on the user, or inherited via a group
  columnHelper.accessor((row) => row.via.kind, {
    id: "via",
    header: "Via",
    meta: { displayName: "Via" },
    filterFn: "equals",
    cell: ({ row }) => renderViaCell(row.original),
  }),

  // Scope: a level badge + the resolved name (id as muted fallback — UX rule 1)
  columnHelper.accessor("scopeLevel", {
    header: "Scope",
    meta: { displayName: "Scope" },
    filterFn: "equals",
    cell: ({ row }) => renderScopeCell(row.original),
  }),

  // State: active (permanent) vs active (PIM) vs eligible
  columnHelper.accessor("state", {
    header: "State",
    meta: { displayName: "State" },
    filterFn: "equals",
    cell: ({ row }) => renderStateBadge(row.original),
  }),

  // Tier — the cell text is the filter value; rows sort by rank, Azure rows on their own scale
  columnHelper.accessor(assignmentTierText, {
    id: "tier",
    header: "Tier",
    meta: { displayName: "Tier" },
    filterFn: "equals",
    sortingFn: (a, b) => assignmentTierRank(a.original) - assignmentTierRank(b.original),
    cell: ({ row }) => renderTierCell(row.original),
  }),
];
