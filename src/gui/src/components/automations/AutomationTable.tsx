/**
 * Flat, filterable, sortable data table for automations.
 *
 * Mirrors the CloudUserTable pattern: a fully-configured TanStack
 * Table instance drives the shared DataTable renderer, with per-
 * column filter popovers, global search, active-filter chips, and
 * column visibility. Every column except Actions can be sorted
 * and/or filtered; see getAutomationColumns for the exact plan.
 *
 * Deliberately NO domain grouping and NO category pill bar — we
 * had both and the admin found them in the way. All structure
 * now lives in the column headers themselves, which scales to the
 * 30+ automations tenants end up with without extra UI chrome.
 *
 * The page-level triage banner above this component remains the
 * safety net: it shows failures regardless of how the admin has
 * sorted or filtered the table, so a dangerous filter combination
 * can never silently hide something that needs attention.
 */

import { useEffect, useMemo } from "react";

import {
  DataTable,
  DataTableActiveFilters,
  DataTableColumnVisibility,
  DataTableSearch,
} from "@/components/data-table";
import { useEntityTable } from "@/hooks/useEntityTable";
import {
  getAutomationColumns,
  automationGlobalFilterFn,
} from "@/components/automations/automationColumns";
import type { Automation, AutomationTemplateSummary } from "@/types/automation";

interface AutomationTableProps {
  automations: Automation[];
  templates: AutomationTemplateSummary[];
  onRunNow: (automation: Automation) => void;
  onToggleStatus: (automation: Automation) => void;
  /** Optional: reports current filtered row count so the parent can
   *  surface "Showing N of M" text below the table. */
  onFilteredCountChange?: (count: number) => void;
}

export function AutomationTable({
  automations,
  templates,
  onRunNow,
  onToggleStatus,
  onFilteredCountChange,
}: AutomationTableProps) {
  // ── Columns ────────────────────────────────────────────────────
  const columns = useMemo(
    () =>
      getAutomationColumns({
        onRunNow,
        onToggleStatus,
        templates,
      }),
    [onRunNow, onToggleStatus, templates]
  );

  // ── TanStack Table instance ────────────────────────────────────
  const { table, globalFilter, setGlobalFilter, visibilityStorageKey } =
    useEntityTable({
      data: automations,
      columns,
      // Stable id — keeps filter/sort state consistent across refetches
      getRowId: (row) => row.id,
      storageName: "automations",
      // Resource Type hidden by default — available via the column
      // visibility menu for admins who want to slice by domain.
      visibilityDefaults: { resourceTypeId: false },
      // Default sort is Status ascending — the status column's custom
      // sortingFn implements the triage priority ranking (failed first)
      // with a Next Run ascending tiebreak so the first thing an admin
      // sees on the page is exactly what needs their attention.
      initialSorting: [{ id: "status", desc: false }],
      globalFilterFn: automationGlobalFilterFn,
    });

  // Report filtered count upward for the "Showing N of M" label.
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  useEffect(() => {
    onFilteredCountChange?.(filteredRowCount);
  }, [filteredRowCount, onFilteredCountChange]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <DataTableSearch
          value={globalFilter}
          onChange={setGlobalFilter}
          placeholder="Search all fields..."
        />
        <div className="flex items-center gap-2 sm:ml-auto">
          <DataTableColumnVisibility
            table={table}
            storageKey={visibilityStorageKey}
          />
        </div>
      </div>

      <DataTableActiveFilters table={table} />

      <DataTable
        table={table}
        emptyMessage="No automations match the current filters."
      />

      <p className="text-xs text-muted-foreground">
        Showing {filteredRowCount} of {automations.length} automation
        {automations.length === 1 ? "" : "s"}
      </p>
    </div>
  );
}
