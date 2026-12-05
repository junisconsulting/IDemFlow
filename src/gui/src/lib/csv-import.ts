// Minimal RFC-4180-ish CSV reader for the bulk admin-account import. We only
// need to read three columns, so a focused hand-rolled parser is preferable to
// pulling in a dependency. It handles the things real-world (Excel-exported)
// CSVs throw at us: a UTF-8 BOM, ';' vs ',' delimiters, quoted fields with
// embedded delimiters/newlines, and CRLF/CR line endings.
//
// The write side (template download, results export) reuses lib/csv-export.ts.

import type { BulkCsvRow } from "@/types/bulkAdminAccount";

/** Canonical header names for the import template. */
const BULK_TEMPLATE_HEADERS = ["firstName", "lastName", "manager"] as const;

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
}

/** Pick ';' or ',' by sniffing the first line (our template uses ';'). */
function detectDelimiter(text: string): "," | ";" {
  const firstLine = text.split("\n", 1)[0] ?? "";
  return firstLine.includes(";") ? ";" : ",";
}

/** Split CSV text into records (arrays of raw field strings). */
function splitRecords(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'; // escaped quote ("")
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      record.push(field);
      field = "";
    } else if (c === "\n") {
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += c;
    }
  }
  // Flush the trailing field/record (file without a final newline).
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** Parse CSV text into headers + row objects keyed by the raw header names. */
export function parseCsv(text: string): ParsedCsv {
  // Strip BOM and normalize line endings to \n before the state machine.
  const normalized = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (normalized.trim() === "") return { headers: [], rows: [] };

  const delimiter = detectDelimiter(normalized);
  const records = splitRecords(normalized, delimiter).filter((r) =>
    r.some((cell) => cell.trim() !== ""),
  );
  if (records.length === 0) return { headers: [], rows: [] };

  const headers = records[0].map((h) => h.trim());
  const rows = records.slice(1).map((rec) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (rec[i] ?? "").trim();
    });
    return obj;
  });
  return { headers, rows };
}

/**
 * Map a parsed CSV to canonical BulkCsvRow[]. Header matching is
 * case-insensitive and whitespace-trimmed. Throws a single user-facing error
 * if any required column is missing.
 */
export function toBulkCsvRows(parsed: ParsedCsv): BulkCsvRow[] {
  const byLower = new Map<string, string>(); // lowercased header -> raw header
  for (const h of parsed.headers) byLower.set(h.toLowerCase(), h);

  const missing = BULK_TEMPLATE_HEADERS.filter((c) => !byLower.has(c.toLowerCase()));
  if (missing.length > 0) {
    throw new Error(
      `CSV is missing required column(s): ${missing.join(", ")}. Expected headers: ${BULK_TEMPLATE_HEADERS.join(", ")}.`,
    );
  }

  const fnKey = byLower.get("firstname")!;
  const lnKey = byLower.get("lastname")!;
  const mgrKey = byLower.get("manager")!;

  return parsed.rows.map((r, i) => ({
    rowNumber: i + 1,
    firstName: r[fnKey] ?? "",
    lastName: r[lnKey] ?? "",
    manager: r[mgrKey] ?? "",
  }));
}
