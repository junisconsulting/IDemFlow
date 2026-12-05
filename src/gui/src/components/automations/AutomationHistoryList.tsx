import { useState } from "react";
import {
  Ban,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  History,
  Mail,
  ShieldCheck,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/dateUtils";
import type { AutomationRun, AutomationRunAction } from "@/types/automation";

interface AutomationHistoryListProps {
  runs: AutomationRun[];
  isLoading: boolean;
}

/** Maps a run status to its badge color for quick visual scanning */
const RUN_STATUS_STYLE: Record<string, string> = {
  success: "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200",
  failed: "bg-red-100 text-red-700 hover:bg-red-100 border-red-200",
  partial: "bg-amber-100 text-amber-700 hover:bg-amber-100 border-amber-200",
};

/** Maps an action result to its badge color */
const ACTION_RESULT_STYLE: Record<string, string> = {
  success: "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200",
  failed: "bg-red-100 text-red-700 hover:bg-red-100 border-red-200",
};

/**
 * Strip the "[DRY RUN]" prefix from an action label so the renderer can
 * surface it as a separate badge — keeps the action text scannable
 * instead of repeating "[DRY RUN]" on every row.
 */
function parseActionLabel(action: string): { label: string; isDryRun: boolean } {
  if (action.startsWith("[DRY RUN] ")) {
    let label = action.slice("[DRY RUN] ".length);
    // Drop "Would " prefix where present so the label reads as a verb,
    // not a tentative sentence ("Would disable" → "Disable").
    if (label.startsWith("Would ")) {
      label = label.slice("Would ".length);
      label = label.charAt(0).toUpperCase() + label.slice(1);
    }
    return { label, isDryRun: true };
  }
  return { label: action, isDryRun: false };
}

/**
 * Pick an icon for an action based on its label so the admin can scan
 * the action column visually instead of reading every word.
 */
function getActionIcon(action: string) {
  const lower = action.toLowerCase();
  if (lower.includes("protected")) return ShieldCheck;
  if (lower.includes("disable")) return Ban;
  if (
    lower.includes("send mail") ||
    lower.includes("notify") ||
    lower.includes("notification")
  ) {
    return Mail;
  }
  return null;
}

/**
 * Whether an action is a "protected by exclusion list" entry.
 *
 * Protected rows need different treatment in the result column because
 * they represent the OPPOSITE outcome of a successful disable: the
 * cleanup deliberately did NOT touch this app. Showing the same green
 * "Success" badge as a real disable misleads the admin into thinking
 * cleanup happened on every row.
 */
function isProtectedAction(action: string): boolean {
  return action.toLowerCase().startsWith("protected");
}

/**
 * Strip the "Protected — " prefix from an action label so the action
 * column does not duplicate information that the result badge already
 * conveys. "Protected — matched exclusion list (...)" becomes just
 * "Matched exclusion list (...)".
 */
function stripProtectedPrefix(label: string): string {
  const PREFIX = "Protected — ";
  if (label.startsWith(PREFIX)) {
    const rest = label.slice(PREFIX.length);
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  return label;
}

/**
 * Computes a human-readable duration from two ISO timestamps.
 * Example: "47s", "2m 5s", "1h 3m"
 */
function formatDuration(startIso: string, endIso: string): string {
  const diffMs = new Date(endIso).getTime() - new Date(startIso).getTime();
  const totalSeconds = Math.max(0, Math.floor(diffMs / 1000));

  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
}

/**
 * Accordion-style list of automation execution runs.
 * Each run can be expanded to reveal the individual actions taken,
 * letting admins audit exactly what the automation did per resource.
 */
export function AutomationHistoryList({ runs, isLoading }: AutomationHistoryListProps) {
  /** Track which runs are expanded by their run number */
  const [expandedRuns, setExpandedRuns] = useState<Set<number>>(new Set());

  /** Toggle the expanded/collapsed state of a single run entry */
  function toggleRun(runNumber: number) {
    setExpandedRuns((prev) => {
      const next = new Set(prev);
      if (next.has(runNumber)) {
        next.delete(runNumber);
      } else {
        next.add(runNumber);
      }
      return next;
    });
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20 w-full" />
        ))}
      </div>
    );
  }

  /**
   * Render a single top-level action as a group of table rows.
   *
   * Layout strategy: HTML rowspan. The Resource cell on the first row of
   * each group spans all the rows belonging to the same app — so the app
   * name appears once visually and the Action column reads as a vertical
   * timeline of everything that happens to that app (Disable, then mail #1,
   * mail #2, ...). This treats notifications as first-class actions instead
   * of subordinate side-effects, which matches the admin's mental model
   * "what is this run going to do to my app?".
   *
   * The last row of each group gets a thicker bottom border so groups are
   * visually separated without inserting empty separator rows.
   *
   * An action without `children` renders as a single row with rowSpan=1.
   */
  function renderActionRows(action: AutomationRunAction, idx: number) {
    const { label: rawParentLabel, isDryRun: parentIsDryRun } = parseActionLabel(action.action);
    const isProtected = isProtectedAction(action.action);
    const parentLabel = isProtected ? stripProtectedPrefix(rawParentLabel) : rawParentLabel;
    const ParentIcon = getActionIcon(action.action);
    const hasChildren = Array.isArray(action.children) && action.children.length > 0;
    const groupSize = 1 + (hasChildren ? action.children!.length : 0);
    // Border between groups uses an explicit thicker bottom on the last
    // row of each group; rows inside the group use border-b-0 to stay
    // visually attached to the rowspan-merged resource cell.
    const lastInGroupClass = "border-b-2 border-b-border";
    // Subtle tint so protected rows are visually distinct from rows that
    // actually got cleaned up. Kept low-contrast so it doesn't compete
    // with the badge or icons — the admin should still scan the result
    // column for the primary signal.
    const protectedRowClass = isProtected
      ? "bg-slate-50/60 dark:bg-slate-900/30"
      : "";

    // First row: contains the rowspan-merged Resource cell + the parent action.
    const headerRow = (
      <TableRow
        key={`g-${idx}-0`}
        className={`${protectedRowClass} ${hasChildren ? "border-b-0" : lastInGroupClass}`}
      >
        <TableCell className="align-top" rowSpan={groupSize}>
          <div className="font-medium">{action.resourceName}</div>
          <div className="font-mono text-[11px] text-muted-foreground break-all">
            {action.resourceIdentifier}
          </div>
        </TableCell>
        <TableCell className="align-top">
          <div className="flex items-center gap-2">
            {ParentIcon && (
              <ParentIcon
                className={`h-3.5 w-3.5 shrink-0 ${
                  isProtected ? "text-slate-500" : "text-muted-foreground"
                }`}
              />
            )}
            <span className="text-sm">{parentLabel}</span>
            {parentIsDryRun && (
              <Badge
                variant="outline"
                className="h-5 gap-1 px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
              >
                <FlaskConical className="h-2.5 w-2.5" />
                Dry Run
              </Badge>
            )}
          </div>
        </TableCell>
        <TableCell className="align-top">
          {isProtected ? (
            // Distinct badge: outline + slate, not green. Communicates
            // "no cleanup performed on this app" instead of "cleanup ran
            // successfully on this app".
            <Badge
              variant="outline"
              className="gap-1 border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300"
            >
              <ShieldCheck className="h-3 w-3" />
              Protected
            </Badge>
          ) : (
            <Badge className={ACTION_RESULT_STYLE[action.result] ?? ""}>
              {action.result === "success" ? "Success" : "Failed"}
            </Badge>
          )}
          {action.error && (
            <p className="mt-1 text-xs text-red-600">{action.error}</p>
          )}
        </TableCell>
      </TableRow>
    );

    if (!hasChildren) return headerRow;

    // Subsequent rows: omit the Resource cell (covered by the rowspan
    // above) and only show the action + result. Each row is a peer of
    // the parent action, not a subordinate.
    const childRows = action.children!.map((child, cIdx) => {
      const { label: childLabel, isDryRun: childIsDryRun } = parseActionLabel(child.action);
      const isLast = cIdx === action.children!.length - 1;
      const ChildIcon = getActionIcon(child.action) ?? Mail;
      return (
        <TableRow
          key={`g-${idx}-${cIdx + 1}`}
          className={isLast ? lastInGroupClass : "border-b-0"}
        >
          <TableCell className="align-top">
            <div className="flex items-center gap-2">
              <ChildIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="text-sm">{childLabel}</span>
              {childIsDryRun && (
                <Badge
                  variant="outline"
                  className="h-5 gap-1 px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
                >
                  <FlaskConical className="h-2.5 w-2.5" />
                  Dry Run
                </Badge>
              )}
            </div>
          </TableCell>
          <TableCell className="align-top">
            <Badge className={ACTION_RESULT_STYLE[child.result] ?? ""}>
              {child.result === "success" ? "Success" : "Failed"}
            </Badge>
            {child.error && (
              <p className="mt-1 text-xs text-red-600">{child.error}</p>
            )}
          </TableCell>
        </TableRow>
      );
    });

    return [headerRow, ...childRows];
  }

  if (runs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <History className="mb-4 h-12 w-12 text-muted-foreground" />
        <h3 className="mb-2 text-lg font-semibold">No executions yet</h3>
        <p className="max-w-md text-sm text-muted-foreground">
          This automation has not been executed. Trigger a manual run or wait
          for the next scheduled execution.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {runs.map((run) => {
        const isExpanded = expandedRuns.has(run.runNumber);
        // "resources", not "apps": guest jobs group their rows with children too (seen 2026-12-05).
        const processedLabel = `${run.processedCount} resource${run.processedCount !== 1 ? "s" : ""} processed`;

        return (
          <Card key={run.runNumber}>
            {/* Clickable run summary row */}
            <button
              type="button"
              className="flex w-full items-center gap-4 p-4 text-left hover:bg-muted/50 transition-colors rounded-xl"
              onClick={() => toggleRun(run.runNumber)}
            >
              {isExpanded ? (
                <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}

              <div className="flex flex-1 flex-wrap items-center gap-x-6 gap-y-2">
                <span className="font-medium">Run #{run.runNumber}</span>
                <Badge className={RUN_STATUS_STYLE[run.status] ?? ""}>
                  {run.status.charAt(0).toUpperCase() + run.status.slice(1)}
                </Badge>
                <span className="text-sm text-muted-foreground">
                  {formatDateTime(run.startedAt)}
                </span>
                <span className="text-sm text-muted-foreground">
                  Duration: {formatDuration(run.startedAt, run.completedAt)}
                </span>
                <span className="text-sm text-muted-foreground">
                  {processedLabel}
                </span>
                <Badge variant="outline" className="text-xs">
                  {run.trigger === "manual" ? "Manual" : "Scheduled"}
                </Badge>
              </div>
            </button>

            {/* Expanded detail section with individual actions */}
            {isExpanded && (
              <CardContent className="border-t pt-4">
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <span className="text-muted-foreground">Started:</span>{" "}
                      <span className="font-medium">{formatDateTime(run.startedAt)}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">Completed:</span>{" "}
                      <span className="font-medium">{formatDateTime(run.completedAt)}</span>
                    </div>
                  </div>

                  {run.actions.length > 0 ? (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Resource</TableHead>
                          <TableHead>Action</TableHead>
                          <TableHead className="w-[110px]">Result</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {run.actions.map((action, idx) =>
                          renderActionRows(action, idx)
                        )}
                      </TableBody>
                    </Table>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No individual actions were recorded for this run.
                    </p>
                  )}
                </div>
              </CardContent>
            )}
          </Card>
        );
      })}
    </div>
  );
}
