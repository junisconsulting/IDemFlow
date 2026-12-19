import type { ReactNode } from "react";
import { CheckCircle2, ExternalLink, X, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * The parts of a "What to do" task list (UX rule 8), shared by T0 Protection and Role
 * Assignments: one line per fix with its severity, count, what to do and a "Show" filter, and a
 * green line for what is in order. The pages decide the tasks; these only render them.
 */

export type TaskSeverity = "critical" | "warning" | "hint";

/** A link into the Microsoft Entra admin center, where every fix happens: these pages only read. */
export function AdminCenterLink() {
  return (
    <a href="https://entra.microsoft.com" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">
      Microsoft Entra admin center
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </a>
  );
}

/** Critical red, warning amber, hint muted (UX rule 8). */
const SEVERITY: Record<TaskSeverity, { bar: string; icon: string }> = {
  critical: { bar: "border-l-red-500", icon: "text-red-600 dark:text-red-400" },
  warning: { bar: "border-l-amber-500", icon: "text-amber-600 dark:text-amber-400" },
  hint: { bar: "border-l-muted-foreground/30", icon: "text-muted-foreground" },
};

/** The card around the list; a skeleton while `loading` (nothing is known yet, so no task and no green line). */
export function TaskListCard({ loading, children }: { loading: boolean; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">What to do</CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="space-y-2" aria-label="Loading">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : (
          <ol className="space-y-2">{children}</ol>
        )}
      </CardContent>
    </Card>
  );
}

/** One task: severity bar and icon, title · count, what to do, and its action on the right. */
export function TaskItem({
  severity,
  icon: Icon,
  title,
  count,
  action,
  children,
}: {
  severity: TaskSeverity;
  icon: LucideIcon;
  title: string;
  count: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const tone = SEVERITY[severity];
  return (
    <li className={`flex flex-wrap items-start gap-3 rounded-md border border-l-4 p-3 ${tone.bar}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone.icon}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium">
          {title} <span className="font-normal text-muted-foreground">· {count}</span>
          {severity === "critical" && (
            <Badge variant="outline" className="ml-2 border-red-300 text-red-700 dark:border-red-700 dark:text-red-300">
              Critical
            </Badge>
          )}
        </p>
        {children}
      </div>
      {action}
    </li>
  );
}

/** The green line: what is in order, never silence (UX rule 8). */
export function InOrderLine({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex items-start gap-3 rounded-md border border-l-4 border-l-green-500 p-3">
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm font-medium">{children}</div>
      {action}
    </li>
  );
}

/** "Show" toggles the table filter: a second click on the active one removes it. */
export function ShowButton({ title, pressed, onToggle }: { title: string; pressed: boolean; onToggle: () => void }) {
  return (
    <Button variant={pressed ? "secondary" : "outline"} size="sm" aria-pressed={pressed} aria-label={`Show ${title} in the table`} onClick={onToggle}>
      Show
    </Button>
  );
}

/** The chip above the table while a task filter is on; × removes it. */
export function TaskFilterChip({ title, onClear }: { title: string; onClear: () => void }) {
  return (
    <Badge variant="secondary" className="gap-1 py-1 pl-2.5 pr-1 text-xs font-normal">
      Task: {title}
      <button type="button" aria-label="Remove task filter" className="rounded-sm p-0.5 hover:bg-muted-foreground/20" onClick={onClear}>
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </Badge>
  );
}
