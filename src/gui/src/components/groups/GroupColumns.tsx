import { createColumnHelper } from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  booleanFilterFn,
  countRangeFilterFn,
  dateRangeFilterFn,
  enumFilterFn,
} from "@/components/data-table";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import type { GroupNamingConvention } from "@/types/group";
import {
  ChevronDown,
  ChevronRight,
  ShieldCheck,
  AlertTriangle,
  Zap,
  Lock,
  Building2,
  MessagesSquare,
  Trash2,
  MailWarning,
  ExternalLink,
  Copy,
} from "lucide-react";
import { toast } from "sonner";
import { RowActionsMenu } from "@/components/shared/RowActionsMenu";
import { getEntraGroupUrl } from "@/lib/urls";
import type { EnrichedGroup } from "@/hooks/useGroups";
import type { GroupOwner } from "@/types/group";
import { OwnerManagerPopover } from "@/components/apps/OwnerManagerPopover";
import {
  GroupSignalBadges,
  groupSignalsFor,
} from "@/components/groups/GroupSignalBadges";

const columnHelper = createColumnHelper<EnrichedGroup>();

/** Row-action handlers supplied by GroupsPage. Optional as a whole, matching
 *  the Devices/Apps factories: without it the actions column renders nothing. */
export interface GroupActionCallbacks {
  onDelete: (group: EnrichedGroup) => void;
  onDeleteAndNotify: (group: EnrichedGroup) => void;
}

/** Display labels for the three-way group category */
const CATEGORY_LABEL: Record<EnrichedGroup["category"], string> = {
  security: "Security",
  m365: "M365",
  distribution: "Distribution",
};

/** Amber badge treatment — shared by the "Empty" member count and the
 *  paused-dynamic-rule membership badge */
const AMBER_BADGE =
  "bg-amber-100 text-amber-900 border-amber-300 text-xs dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700";

/** Membership kinds — how members actually get into the group */
const MEMBERSHIP_FILTER_OPTIONS = [
  { value: "assigned", label: "Assigned" },
  { value: "dynamic", label: "Dynamic" },
  { value: "dynamic-paused", label: "Dynamic (paused)" },
];

/** Tier and platform options derive from the existing label maps, so adding a
 *  platform never needs a second list kept in sync by hand. */
const TIER_FILTER_OPTIONS = Object.entries(TIER_LABEL_SHORT).map(
  ([value, label]) => ({ value, label })
);

/** Options for the Signals column's enum filter (static labels — the badge
 *  label may vary per instance, e.g. "Expired", but the id is stable) */
const SIGNAL_FILTER_OPTIONS = [
  { label: "Empty", value: "empty" },
  { label: "No owner", value: "ownerless" },
  { label: "No description", value: "no-description" },
  { label: "Rule paused", value: "dynamic-rule-paused" },
  { label: "Public (M365)", value: "public-m365" },
  { label: "License errors", value: "license-errors" },
  { label: "Expiring / expired", value: "expiring-soon" },
  { label: "Synced", value: "synced" },
  { label: "Stale", value: "stale" },
  // Not a badge: the amber warning beside the name (hasNamingViolation)
  { label: "Naming violation", value: "naming" },
];

/** A managed (grp-*) group whose name breaks the naming convention: the
 *  amber warning in the name cell and the Signals filter's "Naming violation" */
function hasNamingViolation(g: EnrichedGroup): boolean {
  return g.isManaged && !g.parsed.valid;
}

/** Numeric cell for the Members/Owners columns while enrichment is running:
 *  undefined = pending ("…"), null = failed or capped ("—") */
function pendingOrFailed(value: number | null | undefined) {
  if (value === undefined) {
    return <span className="animate-pulse text-xs text-muted-foreground">…</span>;
  }
  return <span className="text-xs text-muted-foreground">—</span>;
}

/**
 * Column definitions for the groups table.
 *
 * A factory (not a static array) because the Owners cell needs the page's
 * cache-patch callback — the same pattern getAppRegistrationColumns uses.
 */
export function getGroupColumns(
  onOwnersUpdated: (groupId: string, owners: GroupOwner[]) => void,
  convention: GroupNamingConvention,
  actions?: GroupActionCallbacks,
  pendingGroupIds?: ReadonlySet<string>
) {
  // Derived here rather than at module scope: the convention is
  // admin-configurable, so a module-level constant would show the shipped
  // families in the filter of a tenant that customised them.
  const familyFilterOptions = convention.families.map((f) => ({
    value: f.token,
    label: f.label,
  }));

  return [
  // Expand toggle
  columnHelper.display({
    id: "expand",
    cell: ({ row }) =>
      row.getCanExpand() ? (
        <button
          onClick={row.getToggleExpandedHandler()}
          className="p-1 text-muted-foreground hover:text-foreground"
          aria-label={row.getIsExpanded() ? "Collapse" : "Expand"}
        >
          {row.getIsExpanded() ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </button>
      ) : null,
    enableHiding: false,
    size: 40,
  }),

  // Display Name — warn icon only for managed groups that break the convention
  columnHelper.accessor("displayName", {
    header: "Group Name",
    enableHiding: false,
    meta: { displayName: "Group Name" },
    cell: ({ getValue, row }) => {
      const g = row.original;
      return (
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm">{getValue()}</span>
          {hasNamingViolation(g) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              </TooltipTrigger>
              <TooltipContent>Naming convention warnings — expand the row for details</TooltipContent>
            </Tooltip>
          )}
        </div>
      );
    },
  }),

  // Category (Security / M365 / Distribution) + orthogonal indicators
  columnHelper.accessor("category", {
    id: "category",
    header: "Type",
    meta: {
      displayName: "Type",
      filterMeta: {
        filterVariant: "enum" as const,
        options: [
          { label: "Security", value: "security" },
          { label: "Microsoft 365", value: "m365" },
          { label: "Distribution", value: "distribution" },
        ],
      },
    },
    filterFn: enumFilterFn,
    cell: ({ getValue, row }) => {
      const g = row.original;
      return (
        <div className="flex items-center gap-1.5">
          <Badge variant="outline" className="text-xs">
            {CATEGORY_LABEL[getValue()]}
          </Badge>
          {g.onPremisesSyncEnabled && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>Synced from on-premises AD</TooltipContent>
            </Tooltip>
          )}
          {g.isTeam && (
            <Tooltip>
              <TooltipTrigger asChild>
                <MessagesSquare className="h-3.5 w-3.5 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>Connected to a Microsoft Teams team</TooltipContent>
            </Tooltip>
          )}
        </div>
      );
    },
  }),

  // Membership — how members get in. A paused dynamic rule is called out
  // because memberships then silently drift from what the rule describes.
  columnHelper.accessor(
    (row) =>
      row.isDynamic
        ? row.membershipRuleProcessingState === "Paused"
          ? "dynamic-paused"
          : "dynamic"
        : "assigned",
    {
      id: "membership",
      header: "Membership",
      meta: {
        displayName: "Membership",
        filterMeta: {
          filterVariant: "enum" as const,
          options: MEMBERSHIP_FILTER_OPTIONS,
        },
      },
      filterFn: enumFilterFn,
      cell: ({ getValue }) => {
        const val = getValue();
        if (val === "assigned") {
          return (
            <Badge variant="secondary" className="text-xs">
              Assigned
            </Badge>
          );
        }
        if (val === "dynamic-paused") {
          return (
            <Badge className={AMBER_BADGE}>
              <Zap className="mr-1 h-3 w-3" />
              Dynamic (paused)
            </Badge>
          );
        }
        return (
          <Badge variant="outline" className="text-xs">
            <Zap className="mr-1 h-3 w-3" />
            Dynamic
          </Badge>
        );
      },
    }
  ),

  // Tier
  columnHelper.accessor((row) => row.parsed.tier, {
    id: "tier",
    header: "Tier",
    meta: {
      displayName: "Tier",
      filterMeta: {
        filterVariant: "enum" as const,
        options: TIER_FILTER_OPTIONS,
      },
    },
    cell: ({ getValue }) => {
      const val = getValue();
      if (!val) return <span className="text-xs text-muted-foreground">—</span>;
      return (
        <Badge className={`${TIER_BADGE[val]} text-xs`}>
          {TIER_LABEL_SHORT[val]}
        </Badge>
      );
    },
    filterFn: enumFilterFn,
  }),

  // Members — count from enrichment. -1 = still unknown, so the "0" preset
  // never matches unenriched rows (countRangeFilterFn coerces non-numbers to 0).
  columnHelper.accessor((row) => row.memberCount ?? -1, {
    id: "memberCount",
    header: "Members",
    meta: {
      displayName: "Members",
      description:
        "Read on Graph v1.0, which may not count service principals: a group whose only members are service principals may show Empty",
      filterMeta: {
        filterVariant: "count-range" as const,
        presets: [
          { label: "Empty (0)", value: "0" },
          { label: "1–9", value: "1-9" },
          { label: "10–99", value: "10-99" },
          { label: "100+", value: "100+" },
        ],
      },
    },
    filterFn: countRangeFilterFn,
    cell: ({ row }) => {
      const count = row.original.memberCount;
      if (typeof count !== "number") return pendingOrFailed(count);
      if (count === 0) {
        return <Badge className={AMBER_BADGE}>Empty</Badge>;
      }
      return <span className="text-sm tabular-nums">{count}</span>;
    },
  }),

  // Owners — names from enrichment, "No owner" badge at zero
  columnHelper.accessor((row) => (row.owners ? row.owners.length : -1), {
    id: "ownerCount",
    header: "Owners",
    meta: {
      displayName: "Owners",
      description:
        "Read on Graph v1.0, which leaves out service principals: a group owned only by a service principal shows No Owner",
      filterMeta: {
        filterVariant: "count-range" as const,
        presets: [
          { label: "No owner (0)", value: "0" },
          { label: "1–2", value: "1-2" },
          { label: "3+", value: "3+" },
        ],
      },
    },
    filterFn: countRangeFilterFn,
    cell: ({ row }) => {
      const g = row.original;
      const owners = g.owners;
      if (owners === undefined || owners === null) return pendingOrFailed(owners);
      // Synced groups: ownership is managed on-premises — read-only display
      if (g.onPremisesSyncEnabled) {
        return owners.length === 0 ? (
          <span className="text-xs text-muted-foreground">—</span>
        ) : (
          <span className="text-xs">
            {owners[0].displayName}
            {owners.length > 1 && (
              <span className="text-muted-foreground"> +{owners.length - 1}</span>
            )}
          </span>
        );
      }
      return (
        <OwnerManagerPopover
          resourceType="group"
          resourceId={g.id}
          resourceName={g.displayName}
          // Popover shell expects a non-null UPN; SP owners have none
          owners={owners.map((o) => ({
            ...o,
            userPrincipalName: o.userPrincipalName ?? "",
          }))}
          // The popover's owner shape carries no mail, so carry it over from
          // the row for owners that were already there. A newly added owner
          // keeps mail: null until the next read — harmless, because the
          // notify dialog re-reads owners rather than trusting this cache.
          onOwnersUpdated={(next) =>
            onOwnersUpdated(
              g.id,
              next.map((o) => ({
                ...o,
                mail: owners.find((prev) => prev.id === o.id)?.mail ?? null,
              }))
            )
          }
          // Owner changes on role-assignable groups need the extra scope
          extraScopes={
            g.isAssignableToRole ? ["RoleManagement.ReadWrite.Directory"] : undefined
          }
        />
      );
    },
  }),

  // Role-assignable
  columnHelper.accessor("isAssignableToRole", {
    header: "Role-Assignable",
    meta: {
      displayName: "Role-Assignable",
      filterMeta: {
        filterVariant: "boolean" as const,
        trueLabel: "Role-assignable",
        falseLabel: "Not role-assignable",
      },
    },
    cell: ({ getValue }) =>
      getValue() ? (
        <ShieldCheck className="h-4 w-4 text-green-600" />
      ) : (
        <span className="text-xs text-muted-foreground">—</span>
      ),
    filterFn: booleanFilterFn,
  }),

  // Nesting — whether Entra refuses to let other groups become members.
  // Graph reports the UNSET state as null, not false (verified live against
  // the DEV tenant 2026-09-04, pinned in graph-core.int.test.ts), and
  // Microsoft documents that default as "security groups support nesting as
  // they do today". null and false therefore mean the same thing to an admin,
  // so both read "Allowed" — treating null as unknown would leave the column
  // empty on every tenant that has not adopted the feature yet, which is
  // exactly the tenant where "which groups still allow nesting?" is the
  // question worth asking.
  //
  // The property applies to security groups only, so everything else is null
  // here: booleanFilterFn matches on inclusion, so those rows drop out of BOTH
  // sides of the filter for free rather than being counted as "Allowed".
  columnHelper.accessor(
    (row) => (row.category === "security" ? row.disableNesting === true : null),
    {
      id: "disableNesting",
      header: "Nesting",
      meta: {
        displayName: "Nesting",
        filterMeta: {
          filterVariant: "boolean" as const,
          trueLabel: "Nesting blocked",
          falseLabel: "Nesting allowed",
        },
      },
      filterFn: booleanFilterFn,
      cell: ({ getValue }) => {
        const val = getValue();
        // Not a security group — the property does not apply at all
        if (val === null)
          return <span className="text-xs text-muted-foreground">—</span>;
        return val ? (
          <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
            <Lock className="h-3.5 w-3.5" />
            Blocked
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">Allowed</span>
        );
      },
    }
  ),

  // Governance signals — filter matches rows carrying ANY selected signal
  columnHelper.accessor((row) => groupSignalsFor(row).map((s) => s.id), {
    id: "signals",
    header: "Signals",
    enableSorting: false,
    meta: {
      displayName: "Signals",
      filterMeta: {
        filterVariant: "enum" as const,
        options: SIGNAL_FILTER_OPTIONS,
      },
    },
    filterFn: (row, columnId, filterValue: string[]) => {
      if (!filterValue || filterValue.length === 0) return true;
      const ids = row.getValue<string[]>(columnId);
      return filterValue.some((v) =>
        v === "naming" ? hasNamingViolation(row.original) : ids.includes(v)
      );
    },
    cell: ({ row }) => <GroupSignalBadges group={row.original} />,
  }),

  // Created
  columnHelper.accessor("createdDateTime", {
    id: "createdDateTime",
    header: "Created",
    sortingFn: "datetime",
    meta: {
      displayName: "Created",
      filterMeta: { filterVariant: "date-range" as const, includeNever: false },
    },
    filterFn: dateRangeFilterFn,
    cell: ({ getValue }) => {
      const val = getValue();
      if (!val) return <span className="text-xs text-muted-foreground">—</span>;
      return (
        <span className="text-xs text-muted-foreground">
          {new Date(val).toLocaleDateString()}
        </span>
      );
    },
  }),

  // ── Columns hidden by default (see useColumnVisibility in GroupsPage).
  // Every filter lives in its column header, so re-showing a column via the
  // Columns menu is also how its filter is reached. An already-active filter
  // stays visible and clearable in the chip bar regardless. ────────────────

  // Source — cloud-native vs synced from on-premises AD. Hidden by default
  // because synced groups are excluded from the query by default (Data
  // scope), which would make this read "Cloud" for every row.
  columnHelper.accessor((row) => row.onPremisesSyncEnabled === true, {
    id: "source",
    header: "Source",
    meta: {
      displayName: "Source",
      filterMeta: {
        filterVariant: "boolean" as const,
        trueLabel: "On-premises synced",
        falseLabel: "Cloud-only",
      },
    },
    filterFn: booleanFilterFn,
    cell: ({ getValue }) =>
      getValue() ? (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Building2 className="h-3.5 w-3.5" />
          On-premises
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">Cloud</span>
      ),
  }),

  // Visibility — join policy and content visibility. Chiefly a Microsoft 365
  // group property, and those are excluded by default, hence hidden.
  columnHelper.accessor((row) => row.visibility ?? "", {
    id: "visibility",
    header: "Visibility",
    meta: {
      displayName: "Visibility",
      filterMeta: {
        filterVariant: "enum" as const,
        options: [
          { label: "Public", value: "Public" },
          { label: "Private", value: "Private" },
          { label: "Hidden membership", value: "HiddenMembership" },
        ],
      },
    },
    filterFn: enumFilterFn,
    cell: ({ getValue }) => {
      const val = getValue();
      if (!val) return <span className="text-xs text-muted-foreground">—</span>;
      return (
        <Badge variant="outline" className="text-xs">
          {val === "HiddenMembership" ? "Hidden membership" : val}
        </Badge>
      );
    },
  }),

  columnHelper.accessor((row) => row.parsed.family, {
    id: "family",
    header: "Family",
    meta: {
      displayName: "Family",
      filterMeta: {
        filterVariant: "enum" as const,
        options: familyFilterOptions,
      },
    },
    cell: ({ getValue, row }) => {
      if (!row.original.isManaged)
        return <span className="text-xs text-muted-foreground">—</span>;
      const val = getValue();
      if (!val) return <Badge variant="destructive" className="text-xs">Unknown</Badge>;
      const label = convention.families.find((f) => f.token === val)?.label;
      return (
        <Badge variant="outline" className="text-xs">
          {label ?? val}
        </Badge>
      );
    },
    filterFn: enumFilterFn,
  }),

  columnHelper.accessor((row) => row.parsed.scope, {
    id: "scope",
    header: "Scope",
    meta: { displayName: "Scope" },
    cell: ({ getValue }) => {
      const val = getValue();
      if (!val) return <span className="text-xs text-muted-foreground">—</span>;
      return <span className="text-xs font-mono">{val}</span>;
    },
  }),

  columnHelper.accessor((row) => row.parsed.roleName, {
    id: "roleName",
    header: "Role",
    meta: { displayName: "Role" },
    cell: ({ getValue }) => {
      const val = getValue();
      if (!val) return <span className="text-xs text-muted-foreground">—</span>;
      return <span className="text-xs font-mono">{val}</span>;
    },
  }),

  columnHelper.accessor("description", {
    header: "Description",
    meta: { displayName: "Description" },
    cell: ({ getValue }) => {
      const val = getValue();
      if (!val) return <span className="text-xs text-muted-foreground italic">No description</span>;
      return (
        <span className="line-clamp-1 text-xs text-muted-foreground">
          {val}
        </span>
      );
    },
  }),

  // Row actions — last, and never hideable, so the menu cannot be lost via
  // the Columns menu. See components/shared/RowActionsMenu for the ordering
  // and styling conventions this follows.
  columnHelper.display({
    id: "actions",
    header: () => null,
    enableSorting: false,
    enableColumnFilter: false,
    enableHiding: false,
    cell: ({ row }) => {
      if (!actions) return null;
      const g = row.original;
      // Synced groups are mastered on-premises — Graph refuses the delete.
      const syncedReason = g.onPremisesSyncEnabled
        ? "Synced from on-premises AD — delete it in Active Directory."
        : undefined;

      return (
        <RowActionsMenu
          label={g.displayName}
          isPending={pendingGroupIds?.has(g.id)}
          actions={[
            {
              id: "delete",
              label: "Delete",
              icon: Trash2,
              destructive: true,
              disabledReason: syncedReason,
              onSelect: () => actions.onDelete(g),
            },
            {
              id: "delete-notify",
              label: "Delete & notify owners",
              icon: MailWarning,
              destructive: true,
              disabledReason: syncedReason,
              onSelect: () => actions.onDeleteAndNotify(g),
            },
            {
              id: "portal",
              label: "Open in Entra Portal",
              icon: ExternalLink,
              href: getEntraGroupUrl(g.id),
              separatorBefore: true,
            },
            {
              id: "copy-id",
              label: "Copy object ID",
              icon: Copy,
              // try/catch inside an async fn, not .then(onError): outside a
              // secure context `navigator.clipboard` is undefined, so the
              // call throws SYNCHRONOUSLY and a rejection handler alone
              // would never fire — the copy would fail silently over http.
              onSelect: async () => {
                try {
                  await navigator.clipboard.writeText(g.id);
                  toast.success("Object ID copied");
                } catch {
                  toast.error("Could not copy to clipboard");
                }
              },
            },
          ]}
        />
      );
    },
  }),
  ];
}
