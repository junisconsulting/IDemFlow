import type { ReactNode } from "react";
import { ArchiveRestore, CheckCircle2, Copy, ExternalLink, Info, Route, UserX, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { kpiValue } from "@/components/tiering/protection/ProtectionKpiStrip";
import type { CopyBlock, ProtectionTask, ProtectionTaskId, ProtectionTaskList as TaskList } from "@/lib/tiering/protectionTasks";

const ENTRA_ADMIN_CENTER = "https://entra.microsoft.com";

/** What the table can be filtered to: one task, or the fully protected objects (spec t0-protection-tasks, decision 10). */
export type TaskFilter = ProtectionTaskId | "protected";

// Microsoft Learn (TAP how-to): "For federated domains, a TAP is preferred over federation."
const SYNCED_ACCOUNT =
  "Without password writeback the password of an account synced from on-premises cannot be reset in Microsoft Entra ID, but an Authentication Administrator can still issue it a Temporary Access Pass, which signs in at Microsoft Entra ID even past a federated identity provider.";

/** Critical: a takeover path is open; warning: not restorable after a deletion; hint: optional (decisions 3, 29). */
const SEVERITY = {
  critical: { bar: "border-l-red-500", icon: "text-red-600 dark:text-red-400" },
  warning: { bar: "border-l-amber-500", icon: "text-amber-600 dark:text-amber-400" },
  hint: { bar: "border-l-muted-foreground/30", icon: "text-muted-foreground" },
} as const;

/** Each task's title, severity, icon and what to do, once per task instead of once per row (decisions 32, 35, 62 of T0 Protection). */
const TASK: Record<ProtectionTaskId, { title: string; severity: keyof typeof SEVERITY; icon: typeof Info; body: (t: ProtectionTask) => ReactNode }> = {
  accounts: {
    title: "Admin accounts without protection by role assignment",
    severity: "critical",
    icon: UserX,
    body: (t) =>
      "Add the accounts to a role-assignable group, best the one role-assignable group without a role that holds every T0 and T1 admin account (grp-protect-adminaccounts in IDemFlow's default naming convention). Admin-account onboarding does not add accounts to it." +
      (t.synced ? ` ${t.synced} of them ${t.synced === 1 ? "is" : "are"} synced from on-premises. ${SYNCED_ACCOUNT}` : ""),
  },
  groups: {
    title: "T0 groups that are not role-assignable",
    severity: "critical",
    icon: Users,
    body: () => "Create each group again as role-assignable, then move its members and assignments over to it.",
  },
  dynamicGroups: {
    title: "Dynamic T0 groups",
    severity: "critical",
    icon: Users,
    body: () =>
      "A dynamic group cannot become role-assignable, and its rule reads attributes User Administrators can change. Replace it with an assigned, role-assignable group, or accept the risk deliberately.",
  },
  preconditions: {
    title: "Takeover preconditions",
    severity: "critical",
    icon: Route,
    body: () => "Gaps in this tenant that turn a T1 role into a takeover path. Each one is listed below the table with what to do.",
  },
  hardDeletion: {
    title: "T0 objects without Hard Deletion Protection",
    severity: "warning",
    icon: ArchiveRestore,
    body: () => (
      <>
        Turn on Hard Deletion Protection in the Microsoft Entra admin center under Backup and recovery, Hard deletion protection: up
        to 20 objects of one type per operation, and it cannot be undone.{" "}
        <a href={ENTRA_ADMIN_CENTER} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">
          Microsoft Entra admin center
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </>
    ),
  },
  hardDeletionT1: {
    title: "T1 admin accounts without Hard Deletion Protection",
    severity: "hint",
    icon: ArchiveRestore,
    body: () => "Not required for T1 admin accounts; consider Hard Deletion Protection for them too.",
  },
};

/** The title of a filter, for the chip and the "Show" buttons' names. */
function taskFilterTitle(filter: TaskFilter): string {
  return filter === "protected" ? "Objects fully protected" : TASK[filter].title;
}

/** "N of M", a lower bound "≥ N" while anything is unknown or unread (decision 5). */
function countText(t: ProtectionTask): string {
  const of = t.of === null ? "" : ` of ${t.of}`;
  const unknown = t.unknown > 0 ? ` · ${t.unknown} more unknown` : "";
  return `${kpiValue(t)}${of}${unknown}`;
}

/** Copies one block of object ids, one per line (decisions 13–14). */
async function copyIds(block: CopyBlock) {
  try {
    // Inside the try: outside a secure context `navigator.clipboard` is undefined and throws synchronously.
    await navigator.clipboard.writeText(block.ids.join("\n"));
    toast.success(`${block.ids.length} ID${block.ids.length === 1 ? "" : "s"} copied`);
  } catch {
    toast.error("Could not copy to clipboard");
  }
}

/** "Show" toggles the table filter: a second click on the active one removes it (decision 11). */
function ShowButton({ filter, active, onShow }: { filter: TaskFilter; active: TaskFilter | null; onShow: (f: TaskFilter | null) => void }) {
  const pressed = active === filter;
  return (
    <Button
      variant={pressed ? "secondary" : "outline"}
      size="sm"
      aria-pressed={pressed}
      aria-label={`Show ${taskFilterTitle(filter)} in the table`}
      onClick={() => onShow(pressed ? null : filter)}
    >
      Show
    </Button>
  );
}

/**
 * T0 Protection's task list (spec t0-protection-tasks): one line per fix with how many objects
 * it concerns out of how many, a filter for the table, and for Hard Deletion Protection the
 * object ids to paste into the Microsoft Entra admin center. It stands where other domain pages
 * show their KPI strip (UX rule 7). `list` is undefined until the first read has returned.
 */
export function ProtectionTaskList({
  list,
  active,
  onShow,
}: {
  list: TaskList | undefined;
  active: TaskFilter | null;
  onShow: (filter: TaskFilter | null) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">What to do</CardTitle>
      </CardHeader>
      <CardContent>
        {!list ? (
          <div className="space-y-2" aria-label="Loading">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : (
          <ol className="space-y-2">
            {list.tasks.map((t) => {
              const { title, severity, icon: Icon, body } = TASK[t.id];
              const tone = SEVERITY[severity];
              return (
                <li key={t.id} className={`flex flex-wrap items-start gap-3 rounded-md border border-l-4 p-3 ${tone.bar}`}>
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone.icon}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm font-medium">
                      {title} <span className="font-normal text-muted-foreground">· {countText(t)}</span>
                      {severity === "critical" && (
                        <Badge variant="outline" className="ml-2 border-red-300 text-red-700 dark:border-red-700 dark:text-red-300">
                          Critical
                        </Badge>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">{body(t)}</p>
                    {t.copyBlocks && t.copyBlocks.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {t.copyBlocks.map((b) => (
                          <Button key={b.label} variant="outline" size="sm" className="h-7 text-xs" onClick={() => copyIds(b)}>
                            <Copy className="mr-1 h-3 w-3" aria-hidden="true" />
                            Copy {b.label}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                  {t.rowIds ? (
                    t.count > 0 && <ShowButton filter={t.id} active={active} onShow={onShow} />
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const heading = document.getElementById("takeover-preconditions");
                        heading?.scrollIntoView({ behavior: "smooth" });
                        heading?.focus({ preventScroll: true });
                      }}
                    >
                      Go to section
                    </Button>
                  )}
                </li>
              );
            })}
            {list.tasks.length === 0 && list.fullyProtected.size === 0 && (
              <li className="text-sm text-muted-foreground">No T0-relevant objects found.</li>
            )}
            {list.fullyProtected.size > 0 && (
              <li className="flex items-start gap-3 rounded-md border border-l-4 border-l-green-500 p-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
                <p className="min-w-0 flex-1 text-sm font-medium">
                  {list.tasks.length === 0 ? "All " : ""}
                  {list.fullyProtected.size} object{list.fullyProtected.size === 1 ? "" : "s"} fully protected
                </p>
                <ShowButton filter="protected" active={active} onShow={onShow} />
              </li>
            )}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

/** The chip above the table while a task filter is on; × removes it (decision 11). */
export function TaskFilterChip({ filter, onClear }: { filter: TaskFilter; onClear: () => void }) {
  return (
    <Badge variant="secondary" className="gap-1 py-1 pl-2.5 pr-1 text-xs font-normal">
      Task: {taskFilterTitle(filter)}
      <button type="button" aria-label="Remove task filter" className="rounded-sm p-0.5 hover:bg-muted-foreground/20" onClick={onClear}>
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </Badge>
  );
}

