/**
 * Browser file download helper.
 *
 * Wraps the Blob → object-URL → synthetic-click dance every export path in
 * the app needs. Kept separate from the CSV and XLSX/PDF builders so a new
 * export format does not have to re-implement it (and forget the
 * revokeObjectURL, which leaks the whole blob for the tab's lifetime).
 */

/** Trigger a browser download of in-memory text content. */
export function downloadFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
