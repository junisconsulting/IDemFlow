import { describe, expect, it } from "vitest";
import { copyBlocks, protectionTasks, type ProtectionTask } from "@/lib/tiering/protectionTasks";
import { type ProtectionRow, type SourceNote, type T0Protection } from "@/lib/tiering/t0Protection";
import type { TakeoverPreconditions } from "@/lib/tiering/takeoverPreconditions";

/** A fully protected T0 group; the tests change what they need. */
const base: ProtectionRow = {
  kind: "group",
  id: "g",
  displayName: "G",
  tier: "t0",
  listedBecause: ["Conditional Access: P (included)"],
  roleAssignment: { state: "yes" },
  hardDeletion: { state: "yes" },
};
const NO = { state: "no" } as const;
const UNKNOWN = { state: "unknown", reason: "403" } as const;
const SYNCED = { state: "notApplicable", reason: "synced" } as const;
const account = (id: string, over: Partial<ProtectionRow> = {}): ProtectionRow => ({ ...base, kind: "user", id, ...over });
const group = (id: string, over: Partial<ProtectionRow> = {}): ProtectionRow => ({ ...base, id, ...over });
const NO_PRECONDITIONS: TakeoverPreconditions = { findings: [], otherGroups: 0, syncedGroups: 0, notes: [] };

const tasksOf = (rows: ProtectionRow[], notes: SourceNote[] = [], preconditions = NO_PRECONDITIONS) =>
  protectionTasks({ rows, notes, activeOnly: false, preconditions } satisfies T0Protection);
const task = (list: ReturnType<typeof tasksOf>, id: ProtectionTask["id"]) => list.tasks.find((t) => t.id === id);

describe("protectionTasks", () => {
  it("counts each task's objects out of the rows its check applies to (spec t0-protection-tasks, decisions 2 and 4)", () => {
    const list = tasksOf([
      account("open", { roleAssignment: NO }),
      account("synced", { roleAssignment: NO, hardDeletion: SYNCED }),
      account("safe"),
      group("plain", { roleAssignment: NO }),
      group("dynamic", { roleAssignment: NO, dynamic: true }),
      group("safe-group"),
      { ...base, kind: "application", id: "app", roleAssignment: null, hardDeletion: NO },
    ]);
    expect(list.tasks.map((t) => t.id)).toEqual(["accounts", "groups", "dynamicGroups", "hardDeletion"]);
    expect(task(list, "accounts")).toMatchObject({ count: 2, of: 3, unknown: 0, complete: true, synced: 1 });
    expect([...task(list, "accounts")!.rowIds!]).toEqual(["open", "synced"]);
    expect(task(list, "groups")).toMatchObject({ count: 1, of: 3 });
    expect(task(list, "dynamicGroups")).toMatchObject({ count: 1, of: 3 });
    // M leaves out the synced account, for which Hard Deletion Protection does not exist.
    expect(task(list, "hardDeletion")).toMatchObject({ count: 1, of: 6, rowIds: new Set(["app"]) });
  });

  it("hides a task with nothing found and nothing unknown, and keeps one with unknowns (decisions 6–7)", () => {
    expect(tasksOf([group("safe")]).tasks).toEqual([]);
    const list = tasksOf([group("unread", { roleAssignment: UNKNOWN, displayName: null }), account("a", { hardDeletion: UNKNOWN })]);
    // An unreadable group's unknown counts once, in the group task.
    expect(list.tasks.map((t) => t.id)).toEqual(["groups", "hardDeletion"]);
    expect(task(list, "groups")).toMatchObject({ count: 0, unknown: 1 });
    expect(task(list, "hardDeletion")).toMatchObject({ count: 0, unknown: 1 });
  });

  it("is incomplete while any source is unread or still being read (decision 5)", () => {
    const list = tasksOf([account("open", { roleAssignment: NO })], [{ label: "Admin accounts", reason: "403", accounts: "partial" }]);
    expect(task(list, "accounts")?.complete).toBe(false);
  });

  it("keeps every task as a lower bound while a source is unread, so nothing reads as all clear (decisions 5 and 7)", () => {
    // Every row that was read is protected, but the Azure groups are still being read: they may hold unprotected
    // groups, never an admin account, so only the group and Hard Deletion Protection tasks stay.
    const reading = tasksOf([group("safe")], [{ label: "Azure groups", reason: "Reading…", pending: true }]);
    expect(reading.tasks.map((t) => [t.id, t.count, t.complete])).toEqual([
      ["groups", 0, false],
      ["dynamicGroups", 0, false],
      ["hardDeletion", 0, false],
    ]);
    // A refused source counts the same; the takeover preconditions follow their own sources.
    expect(tasksOf([group("safe")], [{ label: "Admin accounts", reason: "403", accounts: "unread" }]).tasks).toHaveLength(5);
    // A gap that cannot hide an admin account leaves the account tasks out once they are 0.
    const groupGap = tasksOf([group("safe"), account("a")], [{ label: "Azure groups", reason: "403" }]);
    expect(groupGap.tasks.map((t) => t.id)).toEqual(["groups", "dynamicGroups", "hardDeletion"]);
  });

  it("adds the takeover preconditions as a count without a total and without rows (decision 2.6)", () => {
    const preconditions: TakeoverPreconditions = {
      ...NO_PRECONDITIONS,
      findings: [{ state: "finding" }, { state: "unknown" }] as TakeoverPreconditions["findings"],
    };
    const list = tasksOf([group("plain", { roleAssignment: NO })], [], preconditions);
    expect(list.tasks.map((t) => t.id)).toEqual(["groups", "preconditions"]);
    expect(task(list, "preconditions")).toMatchObject({ count: 1, unknown: 1, complete: true, of: null, rowIds: null });
  });

  it("keeps T1 accounts' missing Hard Deletion Protection a hint task of its own", () => {
    const list = tasksOf([account("t1", { tier: "t1", hardDeletion: NO }), account("t1-ok", { tier: "t1" })]);
    expect(list.tasks.map((t) => t.id)).toEqual(["hardDeletionT1"]);
    expect(task(list, "hardDeletionT1")).toMatchObject({ count: 1, of: 2 });
  });

  it("counts T1 accounts and T1 apps in the T1 hint task, incomplete while a gap may hide either (spec hard-deletion-protection-job, decision 35)", () => {
    const rows = [
      account("t1", { tier: "t1", hardDeletion: NO }),
      { ...base, kind: "servicePrincipal" as const, id: "t1-sp", tier: "t1" as const, roleAssignment: null, hardDeletion: NO },
      { ...base, kind: "application" as const, id: "t1-app", tier: "t1" as const, roleAssignment: null },
    ];
    expect(task(tasksOf(rows), "hardDeletionT1")).toMatchObject({ count: 2, of: 3, complete: true, rowIds: new Set(["t1", "t1-sp"]) });
    expect(task(tasksOf(rows, [{ label: "Applications with T0 or T1 Graph permissions", reason: "403", apps: true }]), "hardDeletionT1")?.complete).toBe(false);
    // A gap that can hide neither accounts nor apps leaves the T1 count complete.
    expect(task(tasksOf(rows, [{ label: "Azure groups", reason: "403" }]), "hardDeletionT1")?.complete).toBe(true);
  });

  it("counts the role-assignable groups among the T0 objects without Hard Deletion Protection (decision 37)", () => {
    const list = tasksOf([group("ra", { hardDeletion: NO }), group("plain", { roleAssignment: NO, hardDeletion: NO }), account("a", { hardDeletion: NO })]);
    expect(task(list, "hardDeletion")).toMatchObject({ count: 3, roleAssignable: 1 });
  });

  it("counts as fully protected only rows whose every applicable check is yes (decision 8)", () => {
    const list = tasksOf([
      group("safe"),
      account("synced-safe", { hardDeletion: SYNCED }),
      { ...base, kind: "servicePrincipal", id: "sp", roleAssignment: null },
      account("t1-hint", { tier: "t1", hardDeletion: NO }),
      account("unknown", { roleAssignment: UNKNOWN }),
    ]);
    expect([...list.fullyProtected]).toEqual(["safe", "synced-safe", "sp"]);
  });
});

describe("copyBlocks", () => {
  it("groups ids by the admin center's object types in blocks of at most 20 (decisions 12–13)", () => {
    const users = Array.from({ length: 21 }, (_, i) => account(`u${i + 1}`));
    const blocks = copyBlocks([group("g1"), ...users, { ...base, kind: "servicePrincipal", id: "sp1" }]);
    expect(blocks.map((b) => [b.label, b.ids.length])).toEqual([
      ["Users 1–20", 20],
      ["Users 21–21", 1],
      ["Groups 1–1", 1],
      ["Service principals 1–1", 1],
    ]);
    expect(blocks[1].ids).toEqual(["u21"]);
  });

  it("copies only the rows whose Hard Deletion Protection is missing, never unknown or not applicable", () => {
    const list = tasksOf([
      group("no", { hardDeletion: NO }),
      group("unknown", { hardDeletion: UNKNOWN }),
      account("synced", { hardDeletion: SYNCED }),
    ]);
    expect(task(list, "hardDeletion")?.copyBlocks).toEqual([{ label: "Groups 1–1", ids: ["no"] }]);
  });
});
