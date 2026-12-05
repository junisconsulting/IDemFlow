/**
 * TanStack Table column definitions for the SCIM provisioning table.
 *
 * The column that carries the page is "Health": it answers "is this
 * connection still live or has it gone orphaned?" in one badge, which is the
 * question the Entra portal can only answer one app at a time. Every other
 * column exists to explain that verdict.
 */

import { createColumnHelper } from "@tanstack/react-table";
import type { Row } from "@tanstack/react-table";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { LifecycleStatusBadge } from "@/components/shared/LifecycleStatusBadge";
import {
  countRangeFilterFn,
  dateRangeFilterFn,
  enumFilterFn,
  booleanFilterFn,
  optionsFrom,
  textContainsFilterFn,
} from "@/components/data-table";
import { DetailField } from "@/components/shared/DetailField";
import { formatDateTime, formatRelativeTime, daysSince } from "@/lib/dateUtils";
import { getEntraServicePrincipalUrl } from "@/lib/urls";
import {
  CONNECTOR_LABEL,
  HEALTH_LABEL,
  STALE_AFTER_DAYS,
  describeQuarantineReason,
  type ConnectionHealth,
} from "@/lib/scim/scimConnection";
import type { ScimConnection } from "@/types/scimConnection";

const columnHelper = createColumnHelper<ScimConnection>();

/**
 * Everything the Health badge needs per verdict:
 *
 * - `badge`  — red for "act now", amber for "look at this"
 * - `title`  — one line explaining the verdict, so an admin never has to look
 *              up what "Orphaned" means in this tool
 * - `rank`   — sort order, worst first. Alphabetical would put "Healthy" on
 *              top and bury a quarantined app, which is the one thing this
 *              page must not do.
 *
 * Labels live in lib/scim/scimConnection.ts because the CSV export and the
 * search box share them; only presentation belongs here.
 */
const HEALTH_UI: Record<ConnectionHealth, { badge: string; title: string; rank: number }> = {
  quarantined: {
    badge: "bg-red-100 text-red-800 border-red-200",
    title:
      "Microsoft has quarantined this connection. It is disabled automatically after four weeks in this state.",
    rank: 0,
  },
  orphaned: {
    badge: "bg-red-100 text-red-800 border-red-200",
    title:
      "The application is disabled, or nobody is assigned to it any more — the job runs against an empty scope.",
    rank: 1,
  },
  stale: {
    badge: "bg-amber-100 text-amber-800 border-amber-200",
    title: `No successful cycle in more than ${STALE_AFTER_DAYS} days, or repeated complete failures.`,
    rank: 2,
  },
  paused: {
    badge: "bg-amber-100 text-amber-800 border-amber-200",
    title: "Stopped by an administrator, or its schedule is switched off.",
    rank: 3,
  },
  "never-run": {
    badge: "bg-muted text-muted-foreground border-border",
    title: "Configured, but no successful cycle on record yet.",
    rank: 4,
  },
  healthy: {
    badge: "bg-emerald-100 text-emerald-800 border-emerald-200",
    title: "Running and provisioning successfully.",
    rank: 5,
  },
};

/**
 * Colour for the "Last success" cell. Deliberately tighter than the shared
 * getStalenessColorClass (90/180 days): a provisioning cycle runs every ~40
 * minutes, so a week of silence is already a broken connection.
 */
function lastSuccessColorClass(days: number | null): string {
  if (days === null) return "text-muted-foreground";
  if (days > 30) return "text-red-600 font-medium";
  if (days > STALE_AFTER_DAYS) return "text-amber-600 font-medium";
  return "text-muted-foreground";
}

/** "142 Users · 8 Groups" — empty when the job has not exported anything yet. */
export function formatEntryCounts(counts: ScimConnection["synchronizedEntryCounts"]): string {
  if (counts.length === 0) return "";
  return counts.map((c) => `${c.count} ${c.type}${c.count === 1 ? "" : "s"}`).join(" · ");
}

export function getScimConnectionColumns() {
  return [
    // ── Expand toggle ─────────────────────────────────────────────────
    columnHelper.display({
      id: "expand",
      header: () => null,
      enableHiding: false,
      cell: ({ row }) => (
        <button
          type="button"
          className="p-0"
          onClick={(e) => {
            e.stopPropagation();
            row.toggleExpanded();
          }}
          aria-label={row.getIsExpanded() ? "Collapse row" : "Expand row"}
        >
          {row.getIsExpanded() ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      ),
      enableSorting: false,
      enableColumnFilter: false,
      size: 30,
    }),

    // ── Application (+ appId subtitle, UX rule 1) ─────────────────────
    columnHelper.accessor("displayName", {
      header: "Application",
      enableHiding: false,
      cell: ({ row }) => (
        <div>
          <a
            href={getEntraServicePrincipalUrl(row.original.spId, row.original.appId)}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium hover:underline inline-flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            {row.original.displayName}
            <ExternalLink className="h-3 w-3 text-muted-foreground" />
          </a>
          <span className="block text-xs font-mono text-muted-foreground truncate max-w-[220px]">
            {row.original.appId}
          </span>
        </div>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Application",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── Health — the verdict this page exists for ─────────────────────
    columnHelper.accessor((row) => HEALTH_LABEL[row.health], {
      id: "health",
      header: "Health",
      cell: ({ row }) => {
        const health = row.original.health;
        return (
          <Badge
            variant="outline"
            className={HEALTH_UI[health].badge}
            title={HEALTH_UI[health].title}
          >
            {HEALTH_LABEL[health]}
          </Badge>
        );
      },
      filterFn: enumFilterFn,
      sortingFn: (a, b) =>
        HEALTH_UI[a.original.health].rank - HEALTH_UI[b.original.health].rank,
      meta: {
        displayName: "Health",
        filterMeta: {
          filterVariant: "enum" as const,
          options: optionsFrom(HEALTH_LABEL),
        },
      },
    }),

    // ── Direction / connector type ────────────────────────────────────
    columnHelper.accessor((row) => CONNECTOR_LABEL[row.connectorKind], {
      id: "connectorKind",
      header: "Type",
      cell: ({ getValue }) => (
        <span className="text-sm text-muted-foreground">{getValue()}</span>
      ),
      filterFn: enumFilterFn,
      meta: {
        displayName: "Type",
        filterMeta: {
          filterVariant: "enum" as const,
          options: optionsFrom(CONNECTOR_LABEL),
        },
      },
    }),

    // ── Template id (raw — this is what Graph and the docs call it) ───
    columnHelper.accessor("templateId", {
      header: "Connector",
      cell: ({ getValue }) => (
        <span className="text-xs font-mono text-muted-foreground">{getValue() || "--"}</span>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Connector",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── Assigned users + groups ───────────────────────────────────────
    columnHelper.accessor((row) => row.assignedPrincipals ?? -1, {
      id: "assignedPrincipals",
      header: "Assigned",
      cell: ({ row }) => {
        const count = row.original.assignedPrincipals;
        // "--" is not zero: an unreadable count must not read as "nobody".
        if (count === null) return <span className="text-sm text-muted-foreground">--</span>;
        return (
          <span
            className={
              count === 0 ? "text-sm text-red-600 font-medium" : "text-sm tabular-nums"
            }
          >
            {count}
          </span>
        );
      },
      filterFn: countRangeFilterFn,
      meta: {
        displayName: "Assigned",
        filterMeta: {
          filterVariant: "count-range" as const,
          presets: [
            { label: "None", value: "0" },
            { label: "1-10", value: "1-10" },
            { label: "11+", value: "11+" },
          ],
        },
      },
    }),

    // ── What the job has actually written ─────────────────────────────
    columnHelper.accessor((row) => formatEntryCounts(row.synchronizedEntryCounts), {
      id: "provisioned",
      header: "Provisioned",
      cell: ({ getValue }) => (
        <span className="text-sm text-muted-foreground">{getValue() || "--"}</span>
      ),
      enableColumnFilter: false,
      meta: { displayName: "Provisioned" },
    }),

    // ── Last successful cycle ─────────────────────────────────────────
    columnHelper.accessor("lastSuccessAt", {
      header: "Last success",
      cell: ({ getValue }) => {
        const value = getValue();
        return (
          <span
            className={`text-sm ${lastSuccessColorClass(daysSince(value))}`}
            title={value ? formatDateTime(value) : "No successful cycle on record"}
          >
            {formatRelativeTime(value)}
          </span>
        );
      },
      filterFn: dateRangeFilterFn,
      meta: {
        displayName: "Last success",
        filterMeta: { filterVariant: "date-range" as const, includeNever: true },
      },
    }),

    // ── The app itself ────────────────────────────────────────────────
    columnHelper.accessor("appEnabled", {
      header: "App status",
      cell: ({ getValue }) => (
        <LifecycleStatusBadge status={getValue() ? "enabled" : "disabled"} />
      ),
      filterFn: booleanFilterFn,
      meta: {
        displayName: "App status",
        filterMeta: {
          filterVariant: "boolean" as const,
          trueLabel: "Enabled",
          falseLabel: "Disabled",
        },
      },
    }),

    // ── Secondary columns, hidden by default ──────────────────────────
    columnHelper.accessor("statusCode", {
      header: "Job status",
      cell: ({ getValue }) => (
        <span className="text-xs font-mono text-muted-foreground">{getValue()}</span>
      ),
      filterFn: enumFilterFn,
      meta: {
        displayName: "Job status",
        filterMeta: {
          filterVariant: "enum" as const,
          options: ["Active", "Paused", "Quarantine", "NotRun", "NotConfigured"].map(
            (v) => ({ label: v, value: v })
          ),
        },
      },
    }),

    columnHelper.accessor("lastExecutionAt", {
      header: "Last run",
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {formatRelativeTime(row.original.lastExecutionAt)}
          {row.original.lastExecutionState && (
            <span className="block text-xs">{row.original.lastExecutionState}</span>
          )}
        </span>
      ),
      filterFn: dateRangeFilterFn,
      meta: {
        displayName: "Last run",
        filterMeta: { filterVariant: "date-range" as const, includeNever: true },
      },
    }),

    columnHelper.accessor("successiveFailures", {
      header: "Failures",
      cell: ({ getValue }) => {
        const count = getValue();
        return (
          <span
            className={`text-sm tabular-nums ${count > 0 ? "text-red-600 font-medium" : "text-muted-foreground"}`}
          >
            {count}
          </span>
        );
      },
      filterFn: countRangeFilterFn,
      meta: {
        displayName: "Failures",
        filterMeta: {
          filterVariant: "count-range" as const,
          presets: [
            { label: "None", value: "0" },
            { label: "1+", value: "1+" },
          ],
        },
      },
    }),
  ];
}

export function renderExpandedScimRow(row: Row<ScimConnection>) {
  const c = row.original;
  const quarantineText = describeQuarantineReason(c.quarantineReason);

  return (
    <div className="space-y-4 bg-muted/30 py-4 px-6">
      {quarantineText && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 space-y-2">
          <p className="text-sm font-semibold text-red-900">Quarantined</p>
          <p className="text-sm text-red-800">{quarantineText}</p>
          {c.troubleshootingUrl && (
            <a
              href={c.troubleshootingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-red-900 underline inline-flex items-center gap-1"
            >
              Microsoft troubleshooting steps
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-6">
        <DetailField label="Publisher">{c.publisherName || "Unknown"}</DetailField>
        <DetailField label="Connector template">
          <span className="font-mono text-xs">{c.templateId || "--"}</span>
        </DetailField>
        <DetailField label="Job ID">
          <span className="font-mono text-xs break-all">{c.jobId}</span>
        </DetailField>

        <DetailField label="Schedule">
          {c.scheduleState}
          {c.scheduleInterval && (
            <span className="text-muted-foreground"> · every {c.scheduleInterval}</span>
          )}
        </DetailField>
        <DetailField label="Last run">
          {formatDateTime(c.lastExecutionAt)}
          {c.lastExecutionState && (
            <span className="text-muted-foreground"> · {c.lastExecutionState}</span>
          )}
        </DetailField>
        <DetailField label="Last successful run">
          {formatDateTime(c.lastSuccessAt)}
        </DetailField>

        <DetailField label="Provisioned objects">
          {c.synchronizedEntryCounts.length > 0 ? (
            <ul>
              {c.synchronizedEntryCounts.map((e) => (
                <li key={e.type}>
                  <span className="tabular-nums">{e.count}</span> {e.type}
                </li>
              ))}
            </ul>
          ) : (
            "None yet"
          )}
        </DetailField>
        <DetailField label="Assigned users and groups">
          {c.assignedPrincipals === null ? "Could not be read" : c.assignedPrincipals}
        </DetailField>
        <DetailField label="Consecutive complete failures">
          {c.successiveFailures}
        </DetailField>
      </div>
    </div>
  );
}

/** Free-text search across the fields an admin would type into the box. */
export function scimConnectionGlobalFilterFn(
  row: { original: ScimConnection },
  _columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;
  const lower = filterValue.toLowerCase();
  const c = row.original;

  const searchFields = [
    c.displayName,
    c.appId,
    c.templateId,
    c.publisherName ?? "",
    HEALTH_LABEL[c.health],
    CONNECTOR_LABEL[c.connectorKind],
    c.statusCode,
  ];

  return searchFields.some((f) => f.toLowerCase().includes(lower));
}
