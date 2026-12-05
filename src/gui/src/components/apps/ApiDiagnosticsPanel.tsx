import { useState } from "react";
import { ChevronDown, ChevronRight, CheckCircle2, XCircle, Info } from "lucide-react";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import type { ActivitySourceDiagnostic } from "@/types/appRegistration";

interface ApiDiagnosticsPanelProps {
  diagnostics: ActivitySourceDiagnostic[];
}

export function ApiDiagnosticsPanel({ diagnostics }: ApiDiagnosticsPanelProps) {
  const [expanded, setExpanded] = useState(false);

  if (diagnostics.length === 0) return null;

  const errorCount = diagnostics.filter((d) => d.status === "error").length;
  const hasErrors = errorCount > 0;

  // All sources OK — no need to show anything
  if (!hasErrors) return null;

  const hasLicenseIssue = diagnostics.some(
    (d) => d.status === "error" && d.hint?.includes("P1")
  );

  return (
    <Alert
      variant={hasErrors ? "destructive" : "default"}
      className={hasErrors ? "border-amber-300 bg-amber-50 text-amber-900" : ""}
    >
      <Info className="h-4 w-4" />
      <AlertTitle>
        <button
          onClick={() => setExpanded((prev) => !prev)}
          className="flex items-center gap-1.5 text-left w-full"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>
            API Diagnostics: {errorCount} of {diagnostics.length} sign-in data
            source{diagnostics.length !== 1 && "s"} failed
          </span>
        </button>
      </AlertTitle>

      {!expanded && hasLicenseIssue && (
        <AlertDescription>
          <p className="text-xs">
            Some features require an Entra ID P1/P2 license. The &quot;Last Usage&quot;
            column may show incomplete data.
          </p>
        </AlertDescription>
      )}

      {expanded && (
        <AlertDescription>
          <div className="mt-2 space-y-1.5">
            {diagnostics.map((d) => (
              <div
                key={d.source}
                className="flex items-start gap-2 text-xs"
              >
                {d.status === "ok" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-green-600 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-red-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <span className="font-medium">{d.source}</span>
                  {d.status === "ok" && d.itemCount !== undefined && (
                    <span className="text-muted-foreground">
                      {" "}
                      — {d.itemCount} record{d.itemCount !== 1 && "s"}
                    </span>
                  )}
                  {d.status === "error" && d.hint && (
                    <span className="text-red-700"> — {d.hint}</span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {hasLicenseIssue && (
            <p className="mt-3 text-xs text-muted-foreground border-t pt-2">
              Without an Entra ID P1 or P2 license, detailed sign-in log
              endpoints are unavailable. The &quot;Last Usage&quot; column will only
              show data from sources that succeeded. Apps without activity data
              will display &quot;No data&quot; instead of &quot;Never&quot;.
            </p>
          )}
        </AlertDescription>
      )}
    </Alert>
  );
}
