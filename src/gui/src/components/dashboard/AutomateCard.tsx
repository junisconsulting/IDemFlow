import { Link } from "react-router-dom";
import { CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { Automate, JobState } from "@/lib/dashboard/jobs";
import type { Source } from "@/lib/dashboard/jobs";

/** A job's state label (decision 32), coloured as the status badges are. */
const JOB_STATE: Record<JobState, { label: string; className: string }> = {
  notSetUp: { label: "Not set up", className: "" },
  off: { label: "Switched off", className: "" },
  dryRun: {
    label: "Dry Run",
    className: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800",
  },
  live: {
    label: "Live",
    className: "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800",
  },
};

/**
 * "Automate" (spec dashboard-priorities, decisions 30-35): how many of the
 * nine core jobs run live, each job's state with its own button, and the
 * next one to set up, whose button is the filled one.
 * One line once all nine run live; only a sentence without IDemFlow Operator.
 */
export function AutomateCard({ automate }: { automate: Source<Automate> }) {
  const body = (() => {
    if (automate.state === "loading") return <p aria-label="Loading" className="text-sm text-foreground/75">…</p>;
    if (automate.state === "refused") return <p className="text-sm text-foreground/75">Jobs are visible to IDemFlow Operators only.</p>;
    if (automate.state === "failed") return <p className="text-sm font-semibold text-amber-700 dark:text-amber-300">Unknown</p>;
    return null;
  })();
  if (automate.state === "ok" && automate.value.next === null)
    return (
      <Card className="py-4">
        <CardContent className="flex items-center gap-2 px-6 text-sm font-medium text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          {automate.value.live} of {automate.value.jobs.length} jobs live
        </CardContent>
      </Card>
    );
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Automate</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {body ??
          (automate.state === "ok" && (
            <>
              <div className="space-y-1.5">
                <p className="text-sm">
                  <span className="font-semibold">{automate.value.live} of {automate.value.jobs.length}</span> jobs live
                </p>
                <Progress value={(automate.value.live / automate.value.jobs.length) * 100} aria-label="Jobs live" />
              </div>
              <ul className="divide-y">
                {automate.value.jobs.map((job) => {
                  const next = job === automate.value.next;
                  return (
                    <li key={job.templateId} className={`flex items-center justify-between gap-2 py-2 ${next ? "font-medium" : ""}`}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-sm">{job.name}</span>
                        {next && <Badge>Next</Badge>}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <Badge variant="outline" className={JOB_STATE[job.state].className}>
                          {JOB_STATE[job.state].label}
                        </Badge>
                        <Button asChild size="sm" variant={next ? "default" : "ghost"} className="h-7">
                          <Link to={job.link}>{job.state === "notSetUp" ? "Set up" : "Open"}</Link>
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          ))}
      </CardContent>
    </Card>
  );
}
