/**
 * Utility for exporting tabular data to CSV files.
 *
 * Uses semicolon (`;`) as the field separator — the de-facto standard for
 * German/European Excel locales where the comma is reserved as the decimal
 * separator. With `;` the file opens directly in columns on double-click;
 * no manual "Text to columns" round-trip is needed, and any commas that
 * appear inside a notes/description field stay inside their cell.
 *
 * RFC-4180-style escaping is still applied so a stray semicolon, quote,
 * or newline inside a cell does not corrupt the row structure.
 *
 * Handles BOM for Excel compatibility and triggers a browser download
 * with a timestamped filename.
 */

import { downloadFile } from "./download";

/** Field separator. Semicolon — see file-level comment for rationale. */
const CSV_DELIMITER = ";";

/** A column definition for CSV export — label + value accessor */
export interface CsvColumn<T> {
  /** Column header shown in the CSV */
  header: string;
  /** Extracts the cell value from a row object */
  accessor: (row: T) => string | number | boolean | null | undefined;
}

/** Escape a value for safe CSV inclusion (RFC 4180) */
function escapeCsvValue(value: unknown): string {
  if (value == null) return "";
  const str = String(value);
  // Wrap in quotes if the value contains the delimiter, quotes, or newlines
  if (str.includes(CSV_DELIMITER) || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Convert rows to a CSV string using the provided column definitions */
export function toCsvString<T>(columns: CsvColumn<T>[], rows: T[]): string {
  const header = columns.map((col) => escapeCsvValue(col.header)).join(CSV_DELIMITER);
  const dataLines = rows.map((row) =>
    columns.map((col) => escapeCsvValue(col.accessor(row))).join(CSV_DELIMITER)
  );
  return [header, ...dataLines].join("\n");
}

/**
 * Trigger a browser download of a CSV file.
 * Prepends a UTF-8 BOM so Excel opens the file with correct encoding.
 */
export function downloadCsv(csvContent: string, filename: string): void {
  const bom = "\uFEFF";
  downloadFile(bom + csvContent, filename, "text/csv;charset=utf-8;");
}

/** Build a timestamped filename like "cloud-users-2026-04-08.csv" */
export function buildCsvFilename(prefix: string): string {
  const date = new Date().toISOString().slice(0, 10);
  return `${prefix}-${date}.csv`;
}
