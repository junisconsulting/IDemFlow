/**
 * Excel (.xlsx) export for the Access Analyzer — the full web-UI output, one
 * sheet per section (Role assignments, API permissions, Credentials, Group
 * memberships, Owned objects). Each sheet keeps its own columns, which a flat
 * CSV cannot (one file, one table).
 *
 * A sheet is emitted only when the analyzed principal kind HAS that section,
 * keyed off the same visibleSections() predicate the UI uses. An empty
 * "Credentials" sheet in a user's report would invite the wrong question, and a
 * spreadsheet has no footnote to explain itself with.
 *
 * write-excel-file is DYNAMICALLY imported (browser entry) so it lands in its
 * own lazy chunk, never the initial bundle. Reads the in-memory result only —
 * no network call. Row text comes from accessExport, shared with the table/PDF.
 */

import {
  roleAssignmentTable,
  appPermissionTable,
  credentialTable,
  groupMembershipTable,
  ownedObjectTable,
  slugify,
} from "@/lib/access/accessExport";
import { visibleSections } from "@/lib/access/principal";
import type { AccessReportMeta } from "@/lib/access/accessExport";
import type { AccessResult } from "@/types/access";

/** A single spreadsheet cell (subset of write-excel-file's CellObject). */
type Cell = { value: string; type?: StringConstructor; fontWeight?: "bold" };

/** Turn a header+rows table into styled cells (bold header, string body). */
function toRows(table: string[][]): Cell[][] {
  return table.map((row, index) =>
    row.map((text) =>
      index === 0
        ? { value: text, fontWeight: "bold" }
        : { value: text, type: String },
    ),
  );
}

/** Auto-fit column widths from the longest cell, clamped to a sane range. */
function columnWidths(table: string[][]): { width: number }[] {
  const count = table[0]?.length ?? 0;
  const widths = new Array<number>(count).fill(0);
  for (const row of table) {
    row.forEach((cell, i) => (widths[i] = Math.max(widths[i], cell.length)));
  }
  return widths.map((w) => ({ width: Math.min(Math.max(w + 2, 10), 60) }));
}

function toSheet(name: string, table: string[][]) {
  return { sheet: name, data: toRows(table), columns: columnWidths(table) };
}

/** Build the workbook for this principal kind and trigger the download. */
export async function exportAccessXlsx(
  result: AccessResult,
  meta: AccessReportMeta,
): Promise<void> {
  const writeXlsxFile = (await import("write-excel-file/browser")).default;
  const sections = visibleSections(result.principal.kind);
  const sheets = [
    toSheet("Role assignments", roleAssignmentTable(result)),
    // API permissions and delegated grants share one sheet: a spreadsheet
    // reader filters on the Type column, which is what the two separate
    // on-screen sections achieve with headings.
    ...(sections.has("appPermissions")
      ? [toSheet("API permissions", appPermissionTable(result))]
      : []),
    ...(sections.has("credentials")
      ? [toSheet("Credentials", credentialTable(result))]
      : []),
    toSheet("Group memberships", groupMembershipTable(result)),
    toSheet("Owned objects", ownedObjectTable(result)),
  ];
  const slug = slugify(meta.principalDisplayName, meta.principalId);
  const date = meta.generatedAt.toISOString().slice(0, 10);
  await writeXlsxFile(sheets).toFile(`access-report-${slug}-${date}.xlsx`);
}
