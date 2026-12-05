/**
 * Column definitions for the AutomationTable using TanStack Table.
 *
 * Mirrors the structure of getCloudUserColumns() so both tables share
 * the same per-column filter/sort experience via the DataTable
 * infrastructure in src/components/data-table. Each column declares
 * its filter variant and filter function; the DataTable renders the
 * popover filter UI from the `meta.filterMeta` it finds here.
 *
 * Default sort is **Status (triage-ranked, Failed first)** with a
 * tiebreak on Next Run ascending — so a fresh visit always shows
 * what needs attention at the top. The admin can override by
 * clicking any sortable column header; the triage banner above the
 * table is the safety net that keeps failures visible even then.
 */

import { Link } from "react-router-dom";
import {
  MoreHorizontal,
  Eye,
  PlayCircle,
  Pause,
  Play,
  Settings,
  AlertTriangle,
} from "lucide-react";
import { createColumnHelper } from "@tanstack/react-table";
import type { ColumnDef, FilterFnOption, Row } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AutomationStatusBadge } from "@/components/automations/AutomationStatusBadge";
import { AutomationScheduleDisplay } from "@/components/automations/AutomationScheduleDisplay";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import {
  OPERATIONAL_CATEGORY_LABEL,
  OPERATIONAL_CATEGORY_ORDER,
  resolveOperationalCategory,
} from "@/lib/operationalCategories";
import { formatDateTime } from "@/lib/dateUtils";
import { RunProgress } from "@/components/automations/RunProgress";
import {
  enumFilterFn,
  textContainsFilterFn,
  dateRangeFilterFn,
} from "@/components/data-table";
import type { Automation, AutomationTemplateSummary } from "@/types/automation";

const columnHelper = createColumnHelper<Automation>();

// ── Status badge colour for the last-run status inline pill ────────
const LAST_RUN_STATUS_STYLE: Record<string, string> = {
  success:
    "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300",
  partial:
    "bg-amber-100 text-amber-700 hover:bg-amber-100 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300",
  failed:
    "bg-red-100 text-red-700 hover:bg-red-100 border-red-200 dark:bg-red-900/30 dark:text-red-300",
};

// ── Triage priority used as the default Status sort order ─────────
//
// Lower number = higher priority = appears first in ascending sort.
// A `lastRunStatus === "failed"` counts as "failed" too — a broken
// run is broken even if the automation's lifecycle status is still
// "enabled". Mirrors the triage banner's logic exactly.
function statusTriageRank(a: Automation): number {
  if (a.status === "failed" || a.lastRunStatus === "failed") return 0;
  if (a.status === "running") return 1;
  if (a.lastRunStatus === "partial") return 2;
  if (a.status === "disabled") return 3;
  if (a.status === "not_configured") return 5;
  return 4;
}

export interface AutomationColumnActions {
  onRunNow: (automation: Automation) => void;
  onToggleStatus: (automation: Automation) => void;
  /** Template summaries so the (hidden) Resource Type column can
   *  resolve templateId → resourceTypeId without the columns file
   *  having to know about the backend API. */
  templates: AutomationTemplateSummary[];
}

/**
 * Build column definitions for the Automations table.
 *
 * Factory function (not a constant) because the Actions column and
 * the Resource Type accessor need callback + template references
 * that differ per parent component instance.
 */
export function getAutomationColumns(
  actions: AutomationColumnActions
): ColumnDef<Automation, unknown>[] {
  const { onRunNow, onToggleStatus, templates } = actions;

  // Tailwind class strings used to make the Category column stay
  // visible when the table scrolls horizontally. Header gets a
  // higher z-index than body cells so it continues to layer above
  // other headers; both use an opaque background so no content
  // bleeds through during scroll. Kept as constants so the header
  // and body stay in lock-step — they are set on separate DOM
  // nodes and a drift would silently break the sticky effect.
  const CATEGORY_HEADER_STICKY =
    "sticky left-0 z-20 bg-background border-r";
  const CATEGORY_CELL_STICKY =
    "sticky left-0 z-10 bg-background border-r";

  return [
    // ── Category (sticky first column) ─────────────────────────────
    // Placed first and pinned on horizontal scroll so the admin
    // always sees what an automation IS, regardless of how many
    // filter columns they reveal on the right. Rendered as bold
    // text rather than a pill — the pill form competed visually
    // with the Tier/Status badges and the admin asked for calmer
    // typography.
    //
    // Single-value: the accessor returns one resolved category so
    // the standard enumFilterFn and sort-by-string work without
    // custom helpers. enableHiding is false because a hidden
    // sticky-first column would leave an awkward gap and defeat
    // the "always see what this row is about" contract of the
    // sticky lane.
    columnHelper.accessor((row) => resolveOperationalCategory(row), {
      id: "category",
      header: "Category",
      enableHiding: false,
      meta: {
        displayName: "Category",
        filterMeta: {
          filterVariant: "enum",
          options: OPERATIONAL_CATEGORY_ORDER.map((k) => ({
            label: OPERATIONAL_CATEGORY_LABEL[k],
            value: k,
          })),
        },
        headerClassName: CATEGORY_HEADER_STICKY,
        cellClassName: CATEGORY_CELL_STICKY,
      },
      filterFn: enumFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const cat = resolveOperationalCategory(row.original);
        return (
          <span className="font-bold text-foreground">
            {OPERATIONAL_CATEGORY_LABEL[cat]}
          </span>
        );
      },
    }) as ColumnDef<Automation, unknown>,

    // ── Name (+ inline description) ────────────────────────────────
    columnHelper.accessor("name", {
      header: "Name",
      meta: {
        displayName: "Name",
        filterMeta: { filterVariant: "text" },
      },
      filterFn: textContainsFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const a = row.original;
        const isFailed =
          a.status === "failed" || a.lastRunStatus === "failed";
        const isUnconfigured = a.status === "not_configured";
        const linkTarget = isUnconfigured
          ? `/automations/templates/${a.templateId}/deploy`
          : `/automations/${a.id}`;
        return (
          <div className="flex items-start gap-2">
            {isFailed && (
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                aria-label="Needs attention"
              />
            )}
            <div className="min-w-0 flex-1">
              <Link
                to={linkTarget}
                className={`font-medium hover:underline ${isUnconfigured ? "text-muted-foreground" : ""}`}
              >
                {a.name}
              </Link>
              <p className={`line-clamp-1 text-xs ${isUnconfigured ? "text-muted-foreground/60" : "text-muted-foreground"}`}>
                {a.description}
              </p>
            </div>
          </div>
        );
      },
    }) as ColumnDef<Automation, unknown>,

    // ── Tier ───────────────────────────────────────────────────────
    columnHelper.accessor("tier", {
      header: "Tier",
      meta: {
        displayName: "Tier",
        filterMeta: {
          filterVariant: "enum",
          options: [
            { label: "T0", value: "t0" },
            { label: "T1", value: "t1" },
            { label: "T2", value: "t2" },
          ],
        },
      },
      filterFn: enumFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => (
        <Badge className={TIER_BADGE[row.original.tier]}>
          {TIER_LABEL_SHORT[row.original.tier]}
        </Badge>
      ),
    }) as ColumnDef<Automation, unknown>,

    // ── Status (default sort column) ───────────────────────────────
    // Custom sortingFn implements the triage priority: failures
    // first, then running, then partial, then paused, then healthy.
    // Tiebreak on Next Run ascending so "due soonest" floats within
    // each priority bucket — admins scanning at 09:00 UTC see what
    // runs next today before what runs tomorrow.
    columnHelper.accessor("status", {
      header: "Status",
      meta: {
        displayName: "Status",
        filterMeta: {
          filterVariant: "enum",
          options: [
            { label: "Failed", value: "failed" },
            { label: "Running", value: "running" },
            { label: "Enabled", value: "enabled" },
            { label: "Disabled", value: "disabled" },
            { label: "Not Configured", value: "not_configured" },
          ],
        },
      },
      filterFn: enumFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      sortingFn: (rowA, rowB) => {
        const pa = statusTriageRank(rowA.original);
        const pb = statusTriageRank(rowB.original);
        if (pa !== pb) return pa - pb;
        // Tiebreak: Next Run ascending, null/undefined goes last.
        const aNext = rowA.original.nextRunAt
          ? new Date(rowA.original.nextRunAt).getTime()
          : Number.POSITIVE_INFINITY;
        const bNext = rowB.original.nextRunAt
          ? new Date(rowB.original.nextRunAt).getTime()
          : Number.POSITIVE_INFINITY;
        return aNext - bNext;
      },
      cell: ({ row }) => <AutomationStatusBadge status={row.original.status} />,
    }) as ColumnDef<Automation, unknown>,

    // ── Mode (Live / Dry Run) ──────────────────────────────────────
    columnHelper.accessor((row) => row.executionMode || "dry-run", {
      id: "mode",
      header: "Mode",
      meta: {
        displayName: "Mode",
        filterMeta: {
          filterVariant: "enum",
          options: [
            { label: "Live", value: "live" },
            { label: "Dry Run", value: "dry-run" },
          ],
        },
      },
      filterFn: enumFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        if (row.original.status === "not_configured") {
          return <span className="text-sm text-muted-foreground">—</span>;
        }
        const mode = row.original.executionMode || "dry-run";
        return (
          <Badge
            variant="outline"
            className={
              mode === "live"
                ? "border-emerald-300 font-semibold text-emerald-700 dark:border-emerald-700 dark:text-emerald-400"
                : "border-zinc-300 text-zinc-500 dark:border-zinc-600 dark:text-zinc-400"
            }
          >
            {mode === "live" ? "Live" : "Dry Run"}
          </Badge>
        );
      },
    }) as ColumnDef<Automation, unknown>,

    // ── Schedule (filter by frequency, not sortable) ───────────────
    columnHelper.accessor((row) => row.schedule?.frequency ?? "none", {
      id: "scheduleFrequency",
      header: "Schedule",
      meta: {
        displayName: "Schedule",
        filterMeta: {
          filterVariant: "enum",
          options: [
            { label: "Every 15 minutes", value: "quarterHourly" },
            { label: "Every few hours", value: "hourly" },
            { label: "Daily", value: "daily" },
            { label: "Weekly", value: "weekly" },
            { label: "Monthly", value: "monthly" },
            { label: "Manual", value: "manual" },
          ],
        },
      },
      filterFn: enumFilterFn as FilterFnOption<Automation>,
      enableSorting: false,
      enableColumnFilter: true,
      cell: ({ row }) =>
        row.original.schedule ? (
          <AutomationScheduleDisplay schedule={row.original.schedule} />
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        ),
    }) as ColumnDef<Automation, unknown>,

    // ── Last Run (date range) ──────────────────────────────────────
    columnHelper.accessor("lastRunAt", {
      header: "Last Run",
      meta: {
        displayName: "Last Run",
        filterMeta: {
          filterVariant: "date-range",
          includeNever: true,
        },
      },
      filterFn: dateRangeFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => {
        const a = row.original;
        // A running job shows since when it runs, its step and a stall (run progress spec 1, 5).
        if (a.status === "running") return <RunProgress automation={a} />;
        return (
          <div className="flex items-center gap-1.5 text-sm">
            {/* Date and time, not "Today": a job can run several times a day. */}
            <span>{formatDateTime(a.lastRunAt)}</span>
            {a.lastRunStatus && (
              <Badge
                className={`h-5 text-[10px] ${
                  LAST_RUN_STATUS_STYLE[a.lastRunStatus] ?? ""
                }`}
              >
                {a.lastRunStatus}
              </Badge>
            )}
          </div>
        );
      },
    }) as ColumnDef<Automation, unknown>,

    // ── Next Run (date range) ──────────────────────────────────────
    columnHelper.accessor("nextRunAt", {
      header: "Next Run",
      meta: {
        displayName: "Next Run",
        filterMeta: {
          filterVariant: "date-range",
          includeNever: true,
        },
      },
      filterFn: dateRangeFilterFn as FilterFnOption<Automation>,
      enableSorting: true,
      enableColumnFilter: true,
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {formatDateTime(row.original.nextRunAt)}
        </span>
      ),
    }) as ColumnDef<Automation, unknown>,

    // ── Resource Type (hidden by default, filterable) ──────────────
    // Resolved via the template map passed into the factory; a job
    // whose template is unknown falls into "Other".
    // Hidden in the default column visibility so the table stays
    // narrow; admins who want to slice by "only Guest automations"
    // enable it from the column-visibility menu and the filter
    // popover becomes available.
    columnHelper.accessor(
      (row) => {
        const tpl = templates.find((t) => t.id === row.templateId);
        return tpl?.resourceTypeId ?? "other";
      },
      {
        id: "resourceTypeId",
        header: "Resource Type",
        enableHiding: true,
        meta: {
          displayName: "Resource Type",
          filterMeta: {
            filterVariant: "enum",
            options: [
              { label: "Guest Users", value: "guest-users" },
              { label: "App Registrations", value: "app-registrations" },
              { label: "Admin Accounts", value: "admin-accounts" },
              { label: "Tenant Configuration", value: "tenant-configuration" },
              { label: "Other", value: "other" },
            ],
          },
        },
        filterFn: enumFilterFn as FilterFnOption<Automation>,
        enableSorting: true,
        enableColumnFilter: true,
        cell: ({ getValue }) => {
          const key = getValue() as string;
          const label =
            key === "guest-users"
              ? "Guest Users"
              : key === "app-registrations"
                ? "App Registrations"
                : key === "admin-accounts"
                  ? "Admin Accounts"
                  : key === "tenant-configuration"
                    ? "Tenant Configuration"
                    : "Other";
          return <span className="text-sm text-muted-foreground">{label}</span>;
        },
      }
    ) as ColumnDef<Automation, unknown>,

    // ── Actions (icon-only dropdown) ───────────────────────────────
    columnHelper.display({
      id: "actions",
      enableHiding: false,
      cell: ({ row }) => {
        const a = row.original;

        if (a.status === "not_configured") {
          return (
            <Button variant="outline" size="sm" asChild>
              <Link to={`/automations/templates/${a.templateId}/deploy`}>
                <Settings className="mr-1 h-3.5 w-3.5" />
                Set Up
              </Link>
            </Button>
          );
        }

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="shrink-0">
                <MoreHorizontal className="h-4 w-4" />
                <span className="sr-only">Actions</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <Link to={`/automations/${a.id}`}>
                  <Eye className="h-4 w-4" />
                  View Details
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => onRunNow(a)}
                disabled={a.status === "running"}
              >
                <PlayCircle className="h-4 w-4" />
                Run Now
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => onToggleStatus(a)}
                disabled={a.status === "running"}
              >
                {a.status === "enabled" ? (
                  <>
                    <Pause className="h-4 w-4" />
                    Disable
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" />
                    Enable
                  </>
                )}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    }) as ColumnDef<Automation, unknown>,
  ];
}

/**
 * Global search across all user-visible automation fields. Mirrors
 * cloudUserGlobalFilterFn — keeps the search bar finding rows by
 * name, description, templateId, tier, status, mode, schedule label
 * and category labels (so typing "hygiene" finds every row tagged
 * hygiene even when the Category column is collapsed behind the
 * column-visibility menu).
 */
export function automationGlobalFilterFn(
  row: Row<Automation>,
  _columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;

  const lowerSearch = filterValue.toLowerCase();
  const a = row.original;
  const cat = resolveOperationalCategory(a);

  const searchableFields: string[] = [
    a.name,
    a.description ?? "",
    a.templateId ?? "",
    a.tier.toUpperCase(),
    a.status === "not_configured" ? "not configured" : a.status,
    a.executionMode ?? "dry-run",
    a.schedule?.frequency ?? "",
    a.lastRunStatus ?? "",
    OPERATIONAL_CATEGORY_LABEL[cat].toLowerCase(),
    cat,
  ];

  return searchableFields.some((field) =>
    field.toLowerCase().includes(lowerSearch)
  );
}
