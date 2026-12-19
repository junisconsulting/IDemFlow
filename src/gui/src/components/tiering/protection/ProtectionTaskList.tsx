import type { ReactNode } from "react";
import { ArchiveRestore, Copy, Route, UserX, Users, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { kpiValue } from "@/components/tiering/protection/ProtectionKpiStrip";
import { AdminCenterLink, InOrderLine, ShowButton as TaskShowButton, TaskItem, TaskListCard, type TaskSeverity } from "@/components/tiering/TaskList";
import { formatDateTime } from "@/lib/dateUtils";
import type { HdpJobLink } from "@/lib/automations/hardDeletionJob";
import type { CopyBlock, ProtectionTask, ProtectionTaskId, ProtectionTaskList as TaskList } from "@/lib/tiering/protectionTasks";


/** What the table can be filtered to: one task, or the fully protected objects (spec t0-protection-tasks, decision 10). */
export type TaskFilter = ProtectionTaskId | "protected";

// Microsoft Learn (TAP how-to): "For federated domains, a TAP is preferred over federation."
const SYNCED_ACCOUNT =
  "Without password writeback the password of an account synced from on-premises cannot be reset in Microsoft Entra ID, but an Authentication Administrator can still issue it a Temporary Access Pass, which signs in at Microsoft Entra ID even past a federated identity provider.";

/**
 * Each task's title, severity, icon and what to do, once per task instead of once per row (decisions 32, 35, 62 of T0 Protection).
 * Critical: a takeover path is open; warning: not restorable after a deletion; hint: optional (decisions 3, 29).
 */
const TASK: Record<
  ProtectionTaskId,
  { title: string; severity: TaskSeverity; icon: LucideIcon; body: (t: ProtectionTask, job: HdpJobLink | null) => ReactNode }
> = {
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
    body: (t, job) => (
      <>
        Turn on Hard Deletion Protection in the Microsoft Entra admin center under Backup and recovery, Hard deletion protection: up
        to 20 objects of one type per operation, and it cannot be undone.{" "}
        <AdminCenterLink />
        {job && <HdpJobLine job={job} roleAssignable={t.roleAssignable ?? 0} />}
      </>
    ),
  },
  hardDeletionT1: {
    title: "T1 objects without Hard Deletion Protection",
    severity: "hint",
    icon: ArchiveRestore,
    body: () => "Not required for T1 admin accounts and apps; consider Hard Deletion Protection for them too.",
  },
};

/**
 * "…or let the job do it" under the T0 Hard Deletion Protection fix (spec hard-deletion-protection-job,
 * decisions 23, 37): its setup or the job with its last run, and the role-assignable groups it leaves out.
 */
function HdpJobLine({ job, roleAssignable }: { job: HdpJobLink; roleAssignable: number }) {
  return (
    <>
      {" "}Or let the{" "}
      <Link to={job.to} className="font-medium underline">
        Hard Deletion Protection job
      </Link>{" "}
      do it{job.kind === "job" ? ` (last run: ${formatDateTime(job.lastRunAt)})` : ""}.
      {roleAssignable > 0 &&
        ` It leaves out role-assignable groups, ${roleAssignable} here: protect ${roleAssignable === 1 ? "it" : "them"} in the admin center.`}
    </>
  );
}

/** The title of a filter, for the chip and the "Show" buttons' names. */
export function taskFilterTitle(filter: TaskFilter): string {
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
  return <TaskShowButton title={taskFilterTitle(filter)} pressed={pressed} onToggle={() => onShow(pressed ? null : filter)} />;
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
  hdpJob,
}: {
  list: TaskList | undefined;
  active: TaskFilter | null;
  onShow: (filter: TaskFilter | null) => void;
  /** The Hard Deletion Protection job's line; null leaves it out (jobs loading or unreadable). */
  hdpJob: HdpJobLink | null;
}) {
  return (
    <TaskListCard loading={!list}>
      {list && (
        <>
          {list.tasks.map((t) => {
            const { title, severity, icon, body } = TASK[t.id];
            return (
              <TaskItem
                key={t.id}
                severity={severity}
                icon={icon}
                title={title}
                count={countText(t)}
                action={
                  t.rowIds ? (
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
                  )
                }
              >
                <p className="text-xs text-muted-foreground">{body(t, hdpJob)}</p>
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
              </TaskItem>
            );
          })}
          {list.tasks.length === 0 && list.fullyProtected.size === 0 && (
            <li className="text-sm text-muted-foreground">No T0-relevant objects found.</li>
          )}
          {list.fullyProtected.size > 0 && (
            <InOrderLine action={<ShowButton filter="protected" active={active} onShow={onShow} />}>
              {list.tasks.length === 0 ? "All " : ""}
              {list.fullyProtected.size} object{list.fullyProtected.size === 1 ? "" : "s"} fully protected
            </InOrderLine>
          )}
        </>
      )}
    </TaskListCard>
  );
}
