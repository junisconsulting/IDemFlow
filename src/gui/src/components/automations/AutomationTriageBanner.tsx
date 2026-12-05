import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { Automation } from "@/types/automation";

interface AutomationTriageBannerProps {
  automations: Automation[];
}

/**
 * Triage layer shown at the top of the Automations page. Replaces the
 * former "Active / Paused / Failed / Total" KPI strip with an actionable
 * health indicator that surfaces broken automations immediately instead
 * of burying them among healthy rows.
 *
 * Three mutually exclusive states:
 *   - Any failure (run-level OR automation-level) → destructive Alert
 *     listing the affected automations as direct links to their detail
 *     page. This is the "look here first" signal the admin needs when
 *     30+ automations run in parallel.
 *   - No failures but one or more are currently running → neutral info
 *     Alert. Not urgent, but useful context so the admin knows the page
 *     is "live" right now.
 *   - Otherwise → compact green health pill. Quiet by design — the goal
 *     is to not waste vertical space when everything is fine.
 *
 * "Failure" means either the automation's overall status is `failed`
 * OR its most recent run finished with `lastRunStatus === "failed"`.
 * Partial runs are deliberately NOT escalated to the triage banner —
 * they belong in the run history where the admin can inspect which
 * children failed. Treating partials as "all good" here keeps the
 * banner's signal strong.
 */
export function AutomationTriageBanner({ automations }: AutomationTriageBannerProps) {
  const failed = automations.filter(
    (a) => a.status === "failed" || a.lastRunStatus === "failed"
  );
  const running = automations.filter((a) => a.status === "running");
  const total = automations.length;

  if (total === 0) return null;

  if (failed.length > 0) {
    return (
      <Alert className="border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200">
        <AlertTriangle className="h-4 w-4" />
        <AlertTitle>
          {failed.length === 1
            ? "1 automation needs attention"
            : `${failed.length} automations need attention`}
        </AlertTitle>
        <AlertDescription>
          <ul className="mt-1 space-y-0.5">
            {failed.map((a) => (
              <li key={a.id}>
                <Link
                  to={`/automations/${a.id}`}
                  className="font-medium underline underline-offset-2 hover:text-red-700 dark:hover:text-red-100"
                >
                  {a.name}
                </Link>
                <span className="ml-2 text-xs opacity-80">
                  {a.status === "failed"
                    ? "automation marked as failed"
                    : `last run: ${a.lastRunStatus}`}
                </span>
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    );
  }

  if (running.length > 0) {
    return (
      <Alert className="border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
        <Loader2 className="h-4 w-4 animate-spin" />
        <AlertTitle>
          {running.length === 1
            ? "1 automation is currently running"
            : `${running.length} automations are currently running`}
        </AlertTitle>
        <AlertDescription>
          The run history will update automatically when the execution finishes.
        </AlertDescription>
      </Alert>
    );
  }

  // Everything healthy — quiet green pill, one line, no CTA.
  return (
    <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
      <CheckCircle2 className="h-4 w-4" />
      <span>
        All {total} automation{total === 1 ? "" : "s"} healthy
      </span>
    </div>
  );
}

