import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Bot, CircleHelp, ShieldAlert, ShieldCheck, User, Users, type LucideIcon } from "lucide-react";
import { AdminCenterLink, InOrderLine, ShowButton, TaskItem, TaskListCard } from "@/components/tiering/TaskList";
import { PIM_NEEDS_P2, type RoleTask, type RoleTaskId, type RoleTaskList as TaskList } from "@/lib/tiering/roleAssignmentTasks";

/** The stable PIM path first, the preview flow only as a shortcut (decision 14). */
const MAKE_ELIGIBLE =
  "Make each role eligible in PIM so it is active only when needed: PIM → Microsoft Entra roles → Roles → Add assignments (Eligible), then remove the active one under Roles → the role → Active roles (not in its first 5 minutes, and never the last active Global Administrator). If your tenant shows it: Assignments → Active assignments → Manage Assignments (preview).";
const SERVICE_ACCOUNT =
  "An account nobody signs in with as a person is a service account: replace it with a managed identity or a service principal.";

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** "N accounts · M assignments", plus the possibly permanent ones (decision 17). */
function countText(t: RoleTask, unit: string): string {
  const known = `${plural(t.principals, unit)} · ${plural(t.assignments, "assignment")}`;
  if (!t.possible) return known;
  const more = `${t.possible.principals} ${t.principals > 0 ? "more " : ""}may be permanent`;
  return t.principals > 0 ? `${known} · ${more}` : more;
}

/** A link to another IDemFlow page. */
function PageLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="font-medium underline">
      {children}
    </Link>
  );
}

interface TaskText {
  title: string;
  icon: LucideIcon;
  count: (t: RoleTask) => string;
  body: (t: RoleTask, pimUnlicensed: boolean) => ReactNode;
}

/** A user's standing T0 or T1 role (decisions 5, 6, 15, 17, 18). */
function standingBody(t: RoleTask, pimUnlicensed: boolean): ReactNode {
  return (
    <>
      {pimUnlicensed ? PIM_NEEDS_P2 : MAKE_ELIGIBLE} {SERVICE_ACCOUNT}
      {t.possible && ` ${plural(t.possible.principals, "account")} may hold such a role permanently: whether they do is unknown; each row's tooltip says why.`}
      {t.mayIncludeBreakGlass && " This may include break-glass accounts: the declared ones could not be read."} <AdminCenterLink />
    </>
  );
}

/** Each task's title, icon, count and what to do: once per task, not once per row. */
export const ROLE_TASK: Record<RoleTaskId, TaskText> = {
  standingT0: {
    title: "Users holding T0 roles permanently",
    icon: User,
    count: (t) => countText(t, "account"),
    body: standingBody,
  },
  standingT1: {
    title: "Users holding T1 roles permanently",
    icon: User,
    count: (t) => countText(t, "account"),
    body: standingBody,
  },
  apps: {
    title: "Apps holding T0/T1 roles",
    icon: Bot,
    count: (t) => countText(t, "app"),
    body: (t) => (
      <>
        Check whether each app still needs the role, and narrow it where you can: an administrative-unit scope where the role allows
        it (the app then also needs a tenant-wide read role such as Directory Readers), or Exchange RBAC for applications for mailbox
        data. Service principals and managed identities cannot be made eligible in PIM. Where: Roles & admins → the role. For an app
        with a T0 role, see also <PageLink to="/tiering/protection">T0 Protection</PageLink>.
        {t.ownerUnknown ? ` For ${plural(t.ownerUnknown, "app")} the owning tenant could not be read, so ${t.ownerUnknown === 1 ? "it" : "they"} may be Microsoft's.` : ""}{" "}
        <AdminCenterLink />
      </>
    ),
  },
  groups: {
    title: "Groups holding T0/T1 roles permanently",
    icon: Users,
    count: (t) => countText(t, "group"),
    body: () => (
      <>
        Make the group's role assignment eligible in PIM, or make its membership eligible with PIM for Groups. If its members are
        already eligible through PIM for Groups, this is in order. Where: PIM → Microsoft Entra roles → Roles → the role → Add
        assignments (Eligible) for the group, then remove the active one; or PIM → Groups → the group for its membership. Who the
        members are: <PageLink to="/permission-check">Permission Check</PageLink>.{" "}
        <AdminCenterLink />
      </>
    ),
  },
  globalAdmins: {
    title: "Global Administrators",
    icon: ShieldAlert,
    count: (t) =>
      `${t.lowerBound ? "≥ " : ""}${t.principals} ${t.principals === 1 ? "person" : "people"} · ${plural(t.assignments, "assignment")}` +
      (t.severity === "hint" ? ": could not be counted in full" : ""),
    body: (t, pimUnlicensed) => (
      <>
        Microsoft recommends fewer than five. Give each admin who does not need Global Administrator a less privileged role, and keep it
        only on the break-glass accounts.{" "}
        {pimUnlicensed
          ? "Where: Roles & admins → Global Administrator → remove the assignment."
          : "Where: PIM → Microsoft Entra roles → Roles → Global Administrator. If your tenant shows it: PIM → Microsoft Entra roles → Discovery and insights (preview) → Reduce Global Administrators."}
        {t.holders && t.holders.groups.length > 0 && (
          <>
            {" "}
            Also held by {t.holders.groups.length === 1 ? "the group" : "the groups"} {t.holders.groups.join(", ")}, whose members are not
            counted here: <PageLink to="/permission-check">Permission Check</PageLink> shows them.
          </>
        )}
        {t.holders && t.holders.apps.length > 0 && ` Also held by ${t.holders.apps.length === 1 ? "the app" : "the apps"} ${t.holders.apps.join(", ")}.`}
        {t.eligibilitiesUnread && " Eligible assignments could not be read, so some may be missing."} <AdminCenterLink />
      </>
    ),
  },
  breakGlass: {
    title: "Declare your break-glass accounts",
    icon: ShieldCheck,
    count: () => "none declared",
    body: () => (
      <>
        Declare your break-glass accounts so they are not counted. Until then their permanent Global Administrator counts in the T0
        task above. Where: <PageLink to="/tiering/ca">CA Audit</PageLink> → Governance → Break-glass accounts (changing it needs
        IDemFlow Admin).
      </>
    ),
  },
  notJudged: {
    title: "Not everything could be judged",
    icon: CircleHelp,
    count: (t) => countText(t, "holder"),
    body: (t) => (
      <>
        {t.failedReads && t.failedReads.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-5">
            {t.failedReads.map((r) => (
              <li key={r.label}>
                <span className="font-medium">{r.label}:</span> {r.reason}
              </li>
            ))}
          </ul>
        )}
        {t.assignments > 0 && "Each assignment shown as Unknown names its cause in its tooltip. "}
        {t.unknownTier && (
          <>
            Custom roles whose tier is unknown: <PageLink to="/tiering/roles?tab=custom">Role Classification → Custom roles in this tenant</PageLink>.
          </>
        )}
      </>
    ),
  },
};

/**
 * Role Assignments' task list (spec role-assignments-tasks; UX rule 8): one line per fix, most
 * critical first, with "Show" filtering the table to its rows, and a green line for what is in
 * order. `list` is undefined until every read has settled (decision 16).
 */
export function RoleAssignmentTaskList({
  list,
  pimUnlicensed,
  active,
  onShow,
}: {
  list: TaskList | undefined;
  pimUnlicensed: boolean;
  active: RoleTaskId | null;
  onShow: (id: RoleTaskId | null) => void;
}) {
  return (
    <TaskListCard loading={!list}>
      {list && (
        <>
          {list.tasks.map((t) => {
            const { title, icon, count, body } = ROLE_TASK[t.id];
            const pressed = active === t.id;
            return (
              <TaskItem
                key={t.id}
                severity={t.severity}
                icon={icon}
                title={title}
                count={count(t)}
                action={
                  t.rowIds && t.rowIds.size > 0 ? (
                    <ShowButton title={title} pressed={pressed} onToggle={() => onShow(pressed ? null : t.id)} />
                  ) : undefined
                }
              >
                <div className="text-xs text-muted-foreground">{body(t, pimUnlicensed)}</div>
              </TaskItem>
            );
          })}
          {list.inOrder !== null && list.inOrder > 0 && (
            <InOrderLine>
              {list.tasks.length === 0 ? "All " : ""}
              {plural(list.inOrder, "assignment")} in order{" "}
              <span className="font-normal text-muted-foreground">
                (eligible, time-bound, activated, T2, roles of declared break-glass accounts, Microsoft's apps)
              </span>
            </InOrderLine>
          )}
          {list.unclassified > 0 && (
            <li className="px-3 text-xs text-muted-foreground">
              {plural(list.unclassified, "assignment")} of unclassified roles {list.unclassified === 1 ? "is" : "are"} not judged:{" "}
              <PageLink to="/tiering/roles?tab=custom">Role Classification → Custom roles in this tenant</PageLink>.
            </li>
          )}
          {list.tasks.length === 0 && list.inOrder === 0 && list.unclassified === 0 && (
            <li className="text-sm text-muted-foreground">No directory role assignments found.</li>
          )}
        </>
      )}
    </TaskListCard>
  );
}
