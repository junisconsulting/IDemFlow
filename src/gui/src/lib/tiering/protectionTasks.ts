import { type KpiCount, type ProtectionObjectKind, type ProtectionRow, type T0Protection } from "@/lib/tiering/t0Protection";
import { preconditionKpi } from "@/lib/tiering/takeoverPreconditions";

/** The tasks of T0 Protection's task list, in the order the list shows them (spec t0-protection-tasks, decision 2). */
export type ProtectionTaskId = "accounts" | "groups" | "dynamicGroups" | "preconditions" | "hardDeletion" | "hardDeletionT1";

/** Object ids to paste into the Microsoft Entra admin center, one type and at most 20 per block. */
export interface CopyBlock {
  /** e.g. "Users 1–20". */
  label: string;
  ids: string[];
}

export interface ProtectionTask extends KpiCount {
  id: ProtectionTaskId;
  /** Rows the task's check applies to; null where there is no natural total (takeover preconditions). */
  of: number | null;
  /** The rows "show" filters the table to; null for the takeover preconditions, which live in their own section. */
  rowIds: ReadonlySet<string> | null;
  /** Accounts synced from on-premises among the task's rows (admin accounts only). */
  synced?: number;
  /** Hard Deletion Protection tasks only. */
  copyBlocks?: CopyBlock[];
  /**
   * T0 Hard Deletion Protection only: role-assignable groups among the task's rows, which the Hard
   * Deletion Protection job leaves to the admin (spec hard-deletion-protection-job, decision 37).
   */
  roleAssignable?: number;
}

export interface ProtectionTaskList {
  /** Only the tasks with something to do or to find out, or whose sources are not all read (decision 7). */
  tasks: ProtectionTask[];
  /** Rows whose every applicable check is "yes" (decision 8). */
  fullyProtected: ReadonlySet<string>;
}

/** The Microsoft Entra admin center's object types for Hard Deletion Protection, in its own order. */
const COPY_TYPES: { kind: ProtectionObjectKind; label: string }[] = [
  { kind: "user", label: "Users" },
  { kind: "group", label: "Groups" },
  { kind: "application", label: "Applications" },
  { kind: "servicePrincipal", label: "Service principals" },
];

/** The admin center protects at most 20 objects of one type per operation. */
const COPY_BLOCK_SIZE = 20;

/** Decisions 12–13: the ids of the given rows per object type, in blocks of at most 20. */
export function copyBlocks(rows: readonly ProtectionRow[]): CopyBlock[] {
  return COPY_TYPES.flatMap(({ kind, label }) => {
    const ids = rows.filter((r) => r.kind === kind).map((r) => r.id);
    const blocks: CopyBlock[] = [];
    for (let start = 0; start < ids.length; start += COPY_BLOCK_SIZE) {
      const chunk = ids.slice(start, start + COPY_BLOCK_SIZE);
      blocks.push({ label: `${label} ${start + 1}–${start + chunk.length}`, ids: chunk });
    }
    return blocks;
  });
}

/**
 * Derives the task list from what T0 Protection read: one task per fix, each with how many
 * objects it concerns (N), how many its check applies to (M) and how many could not be judged.
 * Counts follow the KPI rule (decision 5): `complete` only once every source is read.
 */
export function protectionTasks(p: T0Protection): ProtectionTaskList {
  const complete = p.notes.length === 0;
  // Only a note with `accounts` can leave an admin account out; the others concern groups and apps (decision 7).
  const accountsComplete = !p.notes.some((n) => n.accounts);
  // T1 objects are accounts and apps (spec hard-deletion-protection-job, decision 35): a gap in either may leave one out.
  const t1Complete = !p.notes.some((n) => n.accounts || n.apps);
  const ids = (rows: ProtectionRow[]) => new Set(rows.map((r) => r.id));

  const accounts = p.rows.filter((r) => r.kind === "user");
  const groups = p.rows.filter((r) => r.kind === "group");
  const withHardDeletion = (rows: ProtectionRow[]) => rows.filter((r) => r.hardDeletion.state !== "notApplicable");
  const t0 = withHardDeletion(p.rows.filter((r) => r.tier === "t0"));
  const t1 = withHardDeletion(p.rows.filter((r) => r.tier === "t1"));

  const unprotectedAccounts = accounts.filter((r) => r.roleAssignment?.state === "no");
  const groupTask = groups.filter((r) => r.roleAssignment?.state === "no" && !r.dynamic);
  const dynamicTask = groups.filter((r) => r.roleAssignment?.state === "no" && r.dynamic);
  const hardDeletionT0 = t0.filter((r) => r.hardDeletion.state === "no");
  const hardDeletionT1 = t1.filter((r) => r.hardDeletion.state === "no");
  const unknownRole = (rows: ProtectionRow[]) => rows.filter((r) => r.roleAssignment?.state === "unknown").length;
  const unknownHardDeletion = (rows: ProtectionRow[]) => rows.filter((r) => r.hardDeletion.state === "unknown").length;

  const preconditions = preconditionKpi(p.preconditions);
  const tasks: ProtectionTask[] = [
    {
      id: "accounts",
      count: unprotectedAccounts.length,
      unknown: unknownRole(accounts),
      complete: accountsComplete,
      of: accounts.length,
      rowIds: ids(unprotectedAccounts),
      // Hard Deletion Protection is "not applicable" only to an object synced from on-premises (decision 74).
      synced: unprotectedAccounts.filter((r) => r.hardDeletion.state === "notApplicable").length,
    },
    // A group that could not be read has no known type: its unknown counts here, never twice.
    { id: "groups", count: groupTask.length, unknown: unknownRole(groups), complete, of: groups.length, rowIds: ids(groupTask) },
    { id: "dynamicGroups", count: dynamicTask.length, unknown: 0, complete, of: groups.length, rowIds: ids(dynamicTask) },
    { id: "preconditions", ...preconditions, of: null, rowIds: null },
    {
      id: "hardDeletion",
      count: hardDeletionT0.length,
      unknown: unknownHardDeletion(t0),
      complete,
      of: t0.length,
      rowIds: ids(hardDeletionT0),
      copyBlocks: copyBlocks(hardDeletionT0),
      roleAssignable: hardDeletionT0.filter((r) => r.kind === "group" && r.roleAssignment?.state === "yes").length,
    },
    {
      id: "hardDeletionT1",
      count: hardDeletionT1.length,
      unknown: unknownHardDeletion(t1),
      complete: t1Complete,
      of: t1.length,
      rowIds: ids(hardDeletionT1),
      copyBlocks: copyBlocks(hardDeletionT1),
    },
  ];

  const fullyProtected = p.rows.filter(
    (r) => (r.roleAssignment === null || r.roleAssignment.state === "yes") && (r.hardDeletion.state === "yes" || r.hardDeletion.state === "notApplicable"),
  );
  // A source not yet read may hold objects this task would count, so the task stays as "≥ 0" (decision 5).
  return { tasks: tasks.filter((t) => t.count > 0 || t.unknown > 0 || !t.complete), fullyProtected: ids(fullyProtected) };
}
