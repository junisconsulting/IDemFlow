import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { runningSince, stalledSince } from "@/lib/automations/runProgress";
import type { Automation } from "@/types/automation";

/**
 * A running job's progress (run progress spec 1, 2, 5): since when it runs,
 * the step it reports, and once nothing changed for ten minutes a yellow
 * hint saying what the stall blocks and how to end it. Renders nothing for a
 * job that is not running.
 */
export function RunProgress({ automation }: { automation: Automation }) {
  if (automation.status !== "running") return null;
  const run = automation.currentRun;
  // Right after Run Now the page knows it runs before the backend answered with its start.
  if (!run) return <span className="text-sm text-muted-foreground">Starting…</span>;
  const now = Date.now();
  const stalled = stalledSince(run, now);
  return (
    <div className="space-y-1 text-sm">
      <div>
        <span>{runningSince(run.startedAt, now)}</span>
        {run.step && <span className="text-muted-foreground"> · {run.step}</span>}
      </div>
      {stalled && (
        <div className="flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            No progress since {stalled}. Scheduled jobs due meanwhile wait until this run ends. Restarting IDemFlow
            ends the run.
          </span>
        </div>
      )}
    </div>
  );
}

/** The outcome words of a finished run, as the history shows them. */
const OUTCOME: Readonly<Record<string, string>> = { success: "Success", partial: "Partial", failed: "Failed" };

/**
 * The toast of a run started on this page once it has ended (run progress
 * spec 9): its real outcome and a way to its history.
 */
export function notifyRunFinished(automation: Automation, openHistory: () => void): void {
  const outcome = OUTCOME[automation.lastRunStatus ?? ""] ?? "unknown";
  const show = automation.lastRunStatus === "failed" ? toast.error : automation.lastRunStatus === "partial" ? toast.warning : toast.success;
  show(`Run finished: ${outcome}`, {
    description: automation.name,
    action: { label: "View history", onClick: openHistory },
  });
}
