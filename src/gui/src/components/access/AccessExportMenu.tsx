import { useState } from "react";
import { Download, FileText, FileSpreadsheet, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AccessReportMeta } from "@/lib/access/accessExport";
import { exportAccessXlsx } from "@/lib/access/accessXlsx";
import { exportAccessPdf } from "@/lib/access/accessPdf";
import type { AccessResult } from "@/types/access";

interface AccessExportMenuProps {
  result: AccessResult;
  tenantName: string;
  tenantId: string;
}

/**
 * "Export ▾" dropdown for the single-user analyzer result: the full output as a
 * multi-sheet Excel workbook, or as a PDF report. Both read the in-memory
 * result only — no Graph call — and both lazy-load their document library.
 */
export function AccessExportMenu({
  result,
  tenantName,
  tenantId,
}: AccessExportMenuProps) {
  const [busy, setBusy] = useState(false);

  // The analyzed principal rides on the result, so the caller does not pass it
  // separately — that guarantees the report header describes the identity the
  // rows actually came from.
  const { principal } = result;
  const meta: AccessReportMeta = {
    principalDisplayName: principal.displayName,
    principalSubtitle: principal.userPrincipalName ?? principal.appId ?? "",
    principalId: principal.id,
    principalKind: principal.kind,
    tenantName,
    tenantId,
    generatedAt: new Date(),
  };

  const run = async (
    fn: () => Promise<void>,
    okMessage: string,
    errMessage: string,
  ) => {
    setBusy(true);
    try {
      await fn();
      toast.success(okMessage);
    } catch {
      toast.error(errMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={busy}>
          <Download className="h-4 w-4" />
          Export
          <ChevronDown className="h-4 w-4 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onClick={() =>
            run(
              () => exportAccessXlsx(result, meta),
              "Access report exported to Excel",
              "Could not generate the Excel workbook",
            )
          }
          disabled={busy}
        >
          <FileSpreadsheet className="mr-2 h-4 w-4" />
          Download Excel (all sections)
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            run(
              () => exportAccessPdf(result, meta),
              "Access report exported to PDF",
              "Could not generate the PDF report",
            )
          }
          disabled={busy}
        >
          <FileText className="mr-2 h-4 w-4" />
          Download PDF (full report)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
