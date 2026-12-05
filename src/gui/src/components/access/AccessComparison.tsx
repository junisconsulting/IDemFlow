import { useMemo, useState } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
} from "@tanstack/react-table";
import type { ColumnDef, Row, SortingState } from "@tanstack/react-table";
import { DataTable } from "@/components/data-table/DataTable";
import {
  accessComparisonColumns,
  membershipComparisonColumns,
  permissionComparisonColumns,
  comparisonRowClass,
} from "@/components/access/ComparisonColumns";
import {
  compareAccessPlane,
  compareMemberships,
  comparePermissions,
} from "@/lib/access/compareAccess";
import type { DiffStatus } from "@/lib/access/compareAccess";
import type { AccessResult, AccessSection } from "@/types/access";

interface AccessComparisonProps {
  resultA: AccessResult;
  resultB: AccessResult;
  nameA: string;
  nameB: string;
  /**
   * Which sections to render — the intersection of what the principal kind can
   * have and what the service filter selects, computed once by the page. One set
   * rather than a boolean per section: the count only grows, and the page
   * already holds exactly this value for the single-principal view.
   */
  sections: Set<AccessSection>;
  /** Show only the differing rows, hiding grants both people hold identically. */
  diffOnly: boolean;
}

/** A row carrying a diff status — the shared shape both comparison row types satisfy. */
interface DiffRow {
  key: string;
  status: DiffStatus;
}

/** One comparison table with its own sort state, rendered once per section. */
function ComparisonSection<T extends DiffRow>({
  title,
  diffCount,
  columns,
  data,
  emptyMessage,
}: {
  title: string;
  diffCount: number;
  // Mirrors how TanStack itself types the `columns` option — the comparison
  // factories emit accessors of several value-types in one array.
  columns: ColumnDef<T, any>[];
  data: T[];
  emptyMessage: string;
}) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-muted-foreground">
        {title}
        {diffCount > 0 && (
          <span className="ml-2 text-xs font-normal">
            · {diffCount} {diffCount === 1 ? "difference" : "differences"}
          </span>
        )}
      </h3>
      <DataTable
        table={table}
        emptyMessage={emptyMessage}
        getRowClassName={(row: Row<T>) => comparisonRowClass(row.original.status)}
      />
    </div>
  );
}

/** A small colour swatch + label for the diff legend. */
function LegendItem({ swatch, label }: { swatch: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-2.5 w-2.5 rounded-sm ${swatch}`} />
      {label}
    </span>
  );
}

/**
 * User-vs-user comparison view for the Access Analyzer.
 *
 * Pure client-side: it merges two already-loaded results by grant identity (see
 * compareAccess.ts) into one diff table per section. No Graph call of its own.
 * Takes the same section set the single-principal view uses, so the dropdown
 * gates both views identically.
 *
 * Both sides are always the same principal KIND — the page refuses a cross-kind
 * pairing, because a user-vs-application diff is 100% differences by
 * construction and none of them are findings.
 */
export function AccessComparison({
  resultA,
  resultB,
  nameA,
  nameB,
  sections,
  diffOnly,
}: AccessComparisonProps) {
  const accessCols = useMemo(
    () => accessComparisonColumns(nameA, nameB),
    [nameA, nameB],
  );
  const membershipCols = useMemo(
    () => membershipComparisonColumns(nameA, nameB),
    [nameA, nameB],
  );
  const permissionCols = useMemo(
    () => permissionComparisonColumns(nameA, nameB),
    [nameA, nameB],
  );

  // The five role-plane diffs, computed once from the two results.
  const planes = useMemo(
    () => ({
      entra: compareAccessPlane(resultA.entra, resultB.entra),
      azure: compareAccessPlane(resultA.azure, resultB.azure),
      exchange: compareAccessPlane(resultA.exchange, resultB.exchange),
      sharepoint: compareAccessPlane(resultA.sharepoint, resultB.sharepoint),
      fabric: compareAccessPlane(resultA.fabric, resultB.fabric),
      defender: compareAccessPlane(resultA.defender, resultB.defender),
      billing: compareAccessPlane(resultA.billing, resultB.billing),
    }),
    [resultA, resultB],
  );
  const memberships = useMemo(
    () => compareMemberships(resultA.groupMemberships, resultB.groupMemberships),
    [resultA, resultB],
  );
  // Application and delegated permissions diff in ONE table: the type column
  // separates them, and side by side is how a reviewer spots that one app holds
  // as an application permission what the other only holds delegated.
  const permissions = useMemo(
    () =>
      comparePermissions(
        [...resultA.appPermissions, ...resultA.delegatedGrants],
        [...resultB.appPermissions, ...resultB.delegatedGrants],
      ),
    [resultA, resultB],
  );

  const countDiffs = (rows: DiffRow[]) =>
    rows.filter((r) => r.status !== "both").length;
  const shown = <T extends DiffRow>(rows: T[]) =>
    diffOnly ? rows.filter((r) => r.status !== "both") : rows;
  const emptyMessage = diffOnly
    ? "No differences in this section."
    : "Neither principal has any entries here.";

  return (
    <div className="space-y-6">
      {/* Legend — what each row tint means. */}
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <LegendItem swatch="bg-rose-400" label={`Only ${nameA}`} />
        <LegendItem swatch="bg-emerald-400" label={`Only ${nameB}`} />
        <LegendItem swatch="bg-amber-400" label="State differs" />
      </div>

      {sections.has("entra") && (
        <ComparisonSection
          title="Entra ID directory roles"
          diffCount={countDiffs(planes.entra)}
          columns={accessCols}
          data={shown(planes.entra)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("azure") && (
        <ComparisonSection
          title="Azure RBAC role assignments (management plane)"
          diffCount={countDiffs(planes.azure)}
          columns={accessCols}
          data={shown(planes.azure)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("exchange") && (
        <ComparisonSection
          title="Exchange Online management roles"
          diffCount={countDiffs(planes.exchange)}
          columns={accessCols}
          data={shown(planes.exchange)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("sharepoint") && (
        <ComparisonSection
          title="SharePoint access"
          diffCount={countDiffs(planes.sharepoint)}
          columns={accessCols}
          data={shown(planes.sharepoint)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("fabric") && (
        <ComparisonSection
          title="Fabric access"
          diffCount={countDiffs(planes.fabric)}
          columns={accessCols}
          data={shown(planes.fabric)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("defender") && (
        <ComparisonSection
          title="Microsoft Defender XDR (Unified RBAC)"
          diffCount={countDiffs(planes.defender)}
          columns={accessCols}
          data={shown(planes.defender)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("billing") && (
        <ComparisonSection
          title="Azure billing accounts"
          diffCount={countDiffs(planes.billing)}
          columns={accessCols}
          data={shown(planes.billing)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("appPermissions") && (
        <ComparisonSection
          title="API permissions"
          diffCount={countDiffs(permissions)}
          columns={permissionCols}
          data={shown(permissions)}
          emptyMessage={emptyMessage}
        />
      )}
      {sections.has("membership") && (
        <ComparisonSection
          title="Group memberships"
          diffCount={countDiffs(memberships)}
          columns={membershipCols}
          data={shown(memberships)}
          emptyMessage={emptyMessage}
        />
      )}
    </div>
  );
}
