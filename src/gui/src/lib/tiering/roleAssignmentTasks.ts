/**
 * The task list of the Role Assignments page (spec role-assignments-tasks): from the enriched
 * assignments and the state of every read behind them, one task per fix, most critical first,
 * with the rows "Show" filters the table to. Pure, so every count and every "could not be read"
 * is unit-tested; the page only renders what this returns.
 */
import { grantKey } from "@/lib/tiering/t0Protection";
import type { EnrichedRoleAssignment } from "@/types/directoryRole";

/** Global Administrator role template ID */
export const GLOBAL_ADMIN_ROLE_ID = "62e90394-69f5-4237-9190-012177145e10";

/** The sentence tasks 5 and 6 and the Permanent hint say without Entra ID P2 (decision 15). */
export const PIM_NEEDS_P2 = "PIM needs Entra ID P2. Without it, keep the holders to those who need the role, and remove the rest.";

/** Microsoft: "fewer than five" Global Administrators (decision 8). */
export const GLOBAL_ADMIN_LIMIT = 5;

export type RoleTaskId = "standingT0" | "standingT1" | "apps" | "groups" | "globalAdmins" | "breakGlass" | "notJudged";
export type Severity = "critical" | "warning" | "hint";

/** One read the tasks depend on: answered, or why not. The page shows no task list while one is still loading. */
export type ReadOutcome = { ok: true } | { ok: false; reason: string };

/** The reads behind the tasks, each answered or failed (decisions 10, 16). */
export interface RoleTaskReads {
  /** PIM's active schedule instances; a missing P2 licence counts as answered (every active assignment is permanent). */
  schedules: ReadOutcome;
  /** The eligibilities; a missing P2 licence counts as answered (there are none). */
  eligibilities: ReadOutcome;
  /** The CA governance store with the declared break-glass accounts. */
  breakGlass: ReadOutcome;
  /** The custom roles and their consent policies (ADR 0025). */
  verdicts: ReadOutcome;
  /** `getByIds`: the apps' owning tenants and the names of single-object scopes. */
  directoryObjects: ReadOutcome;
  /** The administrative units' names. */
  auNames: ReadOutcome;
}

export interface RoleTaskInput {
  assignments: readonly EnrichedRoleAssignment[];
  reads: RoleTaskReads;
  /** How many break-glass accounts the CA governance store declares for this tenant. */
  declaredBreakGlass: number;
}

export interface RoleTask {
  id: RoleTaskId;
  severity: Severity;
  /** Accounts, groups or apps: the unit the admin acts on (count unit, decision "Tasks"). */
  principals: number;
  /** Grants, an activated eligibility (two rows) counted once. */
  assignments: number;
  /** Tasks 5, 6: rows whose state is Unknown, so possibly permanent (decision 17). */
  possible?: { principals: number; assignments: number };
  /** Tasks 5, 6: the declared break-glass accounts could not be read, so they may be counted (decision 18). */
  mayIncludeBreakGlass?: boolean;
  /** Task 7: apps whose owning tenant could not be read (decision 19). */
  ownerUnknown?: number;
  /** Task 8: the count is a lower bound "≥ N" (a group holds the role, or eligibilities are unread). */
  lowerBound?: boolean;
  /** Task 8: the groups and apps holding Global Administrator, by name. */
  holders?: { groups: string[]; apps: string[] };
  /** Task 8: the eligibilities could not be read, so eligible holders may be missing. */
  eligibilitiesUnread?: boolean;
  /** Task 10: each read that failed, and why (decision 10). */
  failedReads?: { label: string; reason: string }[];
  /** Task 10: the custom roles whose tier is Unknown are among its rows (link to Role Classification). */
  unknownTier?: boolean;
  /** The rows "Show" filters the table to; null where the task has none (task 9). */
  rowIds: ReadonlySet<string> | null;
}

export interface RoleTaskList {
  tasks: RoleTask[];
  /** Assignments judged in order (decision 21); null while any read failed, so no green line. */
  inOrder: number | null;
  /** Assignments of Unclassified roles in no task: not judged, never "in order" (decision 11). */
  unclassified: number;
}

const isUser = (a: EnrichedRoleAssignment) => a.principalType === "user";
const isT0T1 = (a: EnrichedRoleAssignment) => a.tier === "t0" || a.tier === "t1";

/** Tasks 5, 6: a user's T0 or T1 role, permanent or possibly permanent, not on a declared break-glass account. */
function standing(tier: "t0" | "t1") {
  return (a: EnrichedRoleAssignment) =>
    isUser(a) && a.isBreakGlass !== true && a.tier === tier && (a.state.kind === "permanent" || a.state.kind === "unknown");
}

/** The row-level tasks, most severe first; a row's severity is the first one it is in (decision 22). */
const ROW_TASKS: { id: RoleTaskId; severity: Severity; holds: (a: EnrichedRoleAssignment) => boolean }[] = [
  { id: "standingT0", severity: "critical", holds: standing("t0") },
  { id: "standingT1", severity: "warning", holds: standing("t1") },
  // Any state: a service principal cannot be made eligible (decision 7).
  { id: "apps", severity: "warning", holds: (a) => a.principalType === "servicePrincipal" && isT0T1(a) && a.appKind !== "microsoft" },
  { id: "groups", severity: "warning", holds: (a) => a.principalType === "group" && isT0T1(a) && a.state.kind === "permanent" },
  { id: "notJudged", severity: "hint", holds: (a) => a.tier === undefined || a.state.kind === "unknown" },
];

/** The severity a row sorts by: its most severe row-level task, or null (tasks 8 and 9 judge counts, not rows). */
export function rowSeverity(a: EnrichedRoleAssignment): Severity | null {
  return ROW_TASKS.find((t) => t.holds(a))?.severity ?? null;
}

/** The finding badge of the Assignment cell (decision 23): known findings only, never on an Unknown state. */
export function findingBadge(a: EnrichedRoleAssignment): "critical" | "warning" | null {
  const task = ROW_TASKS.find((t) => t.holds(a));
  if (!task || task.id === "notJudged") return null;
  // A possibly permanent row of tasks 5, 6 keeps its Unknown badge (decision 17); an app is a finding in any state.
  if (a.state.kind === "unknown" && (task.id === "standingT0" || task.id === "standingT1")) return null;
  return task.severity === "critical" ? "critical" : "warning";
}

/** Sort ranks for the default order: severity, then tier (decision 22). */
const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1, hint: 2 };
const TIER_RANK = (a: EnrichedRoleAssignment) => (a.tier === "t0" ? 0 : a.tier === "t1" ? 1 : a.tier === "t2" ? 2 : a.tier === null ? 3 : 4);

/** The table's default order: row severity, tier (T0, T1, T2, Unclassified, Unknown), principal name. */
export function defaultOrder(a: EnrichedRoleAssignment, b: EnrichedRoleAssignment): number {
  const sev = (x: EnrichedRoleAssignment) => {
    const s = rowSeverity(x);
    return s ? SEVERITY_RANK[s] : 3;
  };
  return (
    sev(a) - sev(b) ||
    TIER_RANK(a) - TIER_RANK(b) ||
    (a.principalDisplayName ?? a.principalId).localeCompare(b.principalDisplayName ?? b.principalId)
  );
}

/** Principals and grants of some rows. */
function count(rows: readonly EnrichedRoleAssignment[]) {
  return { principals: new Set(rows.map((r) => r.principalId.toLowerCase())).size, assignments: new Set(rows.map(grantKey)).size };
}

const ids = (rows: readonly EnrichedRoleAssignment[]) => new Set(rows.map((r) => r.id));

/** The labels of the reads task 10 names (decision 10). */
const READ_LABEL: Record<keyof RoleTaskReads, string> = {
  schedules: "PIM schedules (whether an active role is permanent)",
  eligibilities: "Eligible assignments (missing from the table)",
  breakGlass: "Declared break-glass accounts",
  verdicts: "Custom roles (their tier)",
  directoryObjects: "App owners and object names",
  auNames: "Administrative-unit names",
};

/** Derives the task list (spec role-assignments-tasks, decisions 4–21). */
export function roleAssignmentTasks({ assignments, reads, declaredBreakGlass }: RoleTaskInput): RoleTaskList {
  const rowsOf = (id: RoleTaskId) => assignments.filter(ROW_TASKS.find((t) => t.id === id)!.holds);
  const tasks: RoleTask[] = [];

  // Tasks 5, 6: known permanent plus possibly permanent; open when either exists (decision 17).
  for (const [id, severity] of [["standingT0", "critical"], ["standingT1", "warning"]] as const) {
    const rows = rowsOf(id);
    if (rows.length === 0) continue;
    const known = rows.filter((r) => r.state.kind === "permanent");
    // An account already counted as permanent is not "one more" for another role of Unknown state.
    const knownIds = new Set(known.map((r) => r.principalId.toLowerCase()));
    const possible = rows.filter((r) => r.state.kind === "unknown" && !knownIds.has(r.principalId.toLowerCase()));
    tasks.push({
      id,
      severity,
      ...count(known),
      ...(possible.length > 0 ? { possible: count(possible) } : {}),
      ...(!reads.breakGlass.ok ? { mayIncludeBreakGlass: true } : {}),
      rowIds: ids(rows),
    });
  }

  const apps = rowsOf("apps");
  if (apps.length > 0) {
    const ownerUnknown = count(apps.filter((r) => r.appKind === "ownerUnknown")).principals;
    tasks.push({ id: "apps", severity: "warning", ...count(apps), ...(ownerUnknown > 0 ? { ownerUnknown } : {}), rowIds: ids(apps) });
  }

  const groups = rowsOf("groups");
  if (groups.length > 0) tasks.push({ id: "groups", severity: "warning", ...count(groups), rowIds: ids(groups) });

  // Task 8: people holding Global Administrator, eligible or active, each once, break-glass included.
  const gaRows = assignments.filter((a) => a.roleDefinitionId.toLowerCase() === GLOBAL_ADMIN_ROLE_ID);
  const gaUsers = gaRows.filter(isUser);
  const names = (rows: EnrichedRoleAssignment[]) => [...new Set(rows.map((r) => r.principalDisplayName ?? r.principalId))].sort();
  const holders = { groups: names(gaRows.filter((r) => r.principalType === "group")), apps: names(gaRows.filter((r) => r.principalType === "servicePrincipal")) };
  const lowerBound = holders.groups.length > 0 || !reads.eligibilities.ok;
  const people = count(gaUsers);
  if (people.principals >= GLOBAL_ADMIN_LIMIT || lowerBound) {
    tasks.push({
      id: "globalAdmins",
      severity: people.principals >= GLOBAL_ADMIN_LIMIT ? "warning" : "hint",
      principals: people.principals,
      assignments: people.assignments,
      lowerBound,
      holders,
      ...(!reads.eligibilities.ok ? { eligibilitiesUnread: true } : {}),
      rowIds: ids(gaRows),
    });
  }

  // Task 9: only on a store that answered and declares none; an unread one is task 10's (decision 18).
  if (reads.breakGlass.ok && declaredBreakGlass === 0) {
    tasks.push({ id: "breakGlass", severity: "hint", principals: 0, assignments: 0, rowIds: null });
  }

  // Task 10: every failed read with its cause, and the rows whose tier or state is Unknown.
  const failedReads = (Object.keys(READ_LABEL) as (keyof RoleTaskReads)[]).flatMap((k) => {
    const r = reads[k];
    return r.ok ? [] : [{ label: READ_LABEL[k], reason: r.reason }];
  });
  const notJudged = rowsOf("notJudged");
  if (failedReads.length > 0 || notJudged.length > 0) {
    tasks.push({
      id: "notJudged",
      severity: "hint",
      ...count(notJudged),
      failedReads,
      unknownTier: notJudged.some((r) => r.tier === undefined),
      rowIds: ids(notJudged),
    });
  }

  // Severity order; within one, the order pushed above (decision 4).
  tasks.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  // Grants, like every task: an activated eligibility (two rows) counts once.
  const untasked = assignments.filter((a) => rowSeverity(a) === null);
  const allRead = Object.values(reads).every((r) => r.ok);
  const inOrder = count(untasked.filter((a) => a.tier !== null)).assignments;
  return { tasks, inOrder: allRead ? inOrder : null, unclassified: count(untasked.filter((a) => a.tier === null)).assignments };
}
