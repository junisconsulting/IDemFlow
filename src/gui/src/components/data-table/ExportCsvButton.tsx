import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CsvColumn } from "@/lib/csv-export";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";

interface ExportCsvButtonProps<T> {
  /** The filtered/visible rows to export */
  rows: T[];
  /** Column definitions for the CSV output */
  columns: CsvColumn<T>[];
  /** Filename prefix (e.g., "cloud-users") — date is appended automatically */
  filenamePrefix: string;
  /** Whether the data is still loading */
  disabled?: boolean;
}

/** Button that exports the currently filtered table rows as a CSV download */
export function ExportCsvButton<T>({
  rows,
  columns,
  filenamePrefix,
  disabled,
}: ExportCsvButtonProps<T>) {
  const handleExport = () => {
    const csv = toCsvString(columns, rows);
    const filename = buildCsvFilename(filenamePrefix);
    downloadCsv(csv, filename);
    toast.success(`Exported ${rows.length} rows to CSV`);
  };

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleExport}
      disabled={disabled || rows.length === 0}
      title={rows.length === 0 ? "No rows to export" : `Export ${rows.length} filtered rows as CSV`}
    >
      <Download className="h-4 w-4" />
      Export CSV
    </Button>
  );
}
