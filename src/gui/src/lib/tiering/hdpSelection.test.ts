import { describe, expect, it } from "vitest";
import { selectHdpTargets, type HdpOptions } from "@/lib/tiering/hdpSelection";
import type { ProtectionRow, T0Protection } from "@/lib/tiering/t0Protection";

/** An unprotected, readable T0 group that is not role-assignable; the tests change what they need. */
const base: ProtectionRow = {
  kind: "group",
  id: "g",
  displayName: "G",
  tier: "t0",
  listedBecause: ["Conditional Access: P (included)"],
  roleAssignment: { state: "no" },
  hardDeletion: { state: "no" },
};
const row = (id: string, over: Partial<ProtectionRow> = {}): ProtectionRow => ({ ...base, id, displayName: id, ...over });
const ALL: HdpOptions = {
  tiers: { t0: true, t1: true },
  kinds: { user: true, group: true, application: true, servicePrincipal: true },
};
const protection = (rows: ProtectionRow[], over: Partial<T0Protection> = {}): T0Protection => ({
  rows,
  notes: [],
  activeOnly: false,
  preconditions: { findings: [], otherGroups: 0, syncedGroups: 0, notes: [] },
  ...over,
});
const select = (rows: ProtectionRow[], options = ALL, over: Partial<T0Protection> = {}) =>
  selectHdpTargets(protection(rows, over), options);

describe("selectHdpTargets", () => {
  it("protects only rows read as unprotected and counts protected ones per type (decisions 11, 12)", () => {
    const s = select([
      row("open"),
      row("u", { kind: "user", roleAssignment: { state: "yes" } }),
      row("done", { hardDeletion: { state: "yes" } }),
      row("sp-done", { kind: "servicePrincipal", roleAssignment: null, hardDeletion: { state: "yes" } }),
    ]);
    expect(s.toProtect).toEqual([
      { kind: "group", id: "open", displayName: "open", tier: "t0" },
      { kind: "user", id: "u", displayName: "u", tier: "t0" },
    ]);
    expect(s.alreadyProtected).toEqual({ user: 0, group: 1, application: 0, servicePrincipal: 1 });
    expect(s.skipped).toEqual([]);
  });

  it("skips synced, Microsoft-owned, unreadable and role-assignable objects with their reason (decisions 9, 10, 27, 37)", () => {
    const s = select([
      row("synced-user", { kind: "user", hardDeletion: { state: "notApplicable", reason: "Synced" } }),
      row("ms", { kind: "servicePrincipal", roleAssignment: null, hardDeletion: { state: "notApplicable", reason: "Microsoft's own app" } }),
      row("hdp-unread", { hardDeletion: { state: "unknown", reason: "403" } }),
      row("ra", { roleAssignment: { state: "yes" } }),
      row("gone", { displayName: null }),
      row("sync-unread", { kind: "user", readUnknown: "Its sync state could not be read." }),
    ]);
    expect(s.toProtect).toEqual([]);
    expect(s.skipped.map((t) => [t.id, t.reason, t.detail])).toEqual([
      ["synced-user", "synced", undefined],
      ["ms", "microsoft", undefined],
      ["hdp-unread", "unreadable", "403"],
      ["ra", "roleAssignable", undefined],
      ["gone", "unreadable", "The object could not be read."],
      ["sync-unread", "unreadable", "Its sync state could not be read."],
    ]);
    // An unread object keeps its id as its name.
    expect(s.skipped.find((t) => t.id === "gone")?.displayName).toBe("gone");
  });

  it("counts a role-assignable group that is already protected as protected, not skipped", () => {
    const s = select([row("ra", { roleAssignment: { state: "yes" }, hardDeletion: { state: "yes" } })]);
    expect(s.alreadyProtected.group).toBe(1);
    expect(s.skipped).toEqual([]);
  });

  it("filters by the chosen tiers and object types first (decisions 3, 4, 5)", () => {
    const rows = [
      row("t0-group"),
      row("t1-user", { kind: "user", tier: "t1" }),
      row("t1-app", { kind: "application", tier: "t1", roleAssignment: null }),
      row("t0-sp", { kind: "servicePrincipal", roleAssignment: null, hardDeletion: { state: "yes" } }),
    ];
    const t1Only = select(rows, { ...ALL, tiers: { t0: false, t1: true } });
    expect(t1Only.toProtect.map((t) => t.id)).toEqual(["t1-user", "t1-app"]);
    expect(t1Only.alreadyProtected.servicePrincipal).toBe(0);
    const appsOnly = select(rows, { ...ALL, kinds: { user: false, group: false, application: true, servicePrincipal: true } });
    expect(appsOnly.toProtect.map((t) => t.id)).toEqual(["t1-app"]);
    expect(appsOnly.alreadyProtected.servicePrincipal).toBe(1);
  });

  it("names each source note as a gap and passes on the missing P2 (decisions 22, 28)", () => {
    const s = select([row("a")], ALL, {
      notes: [{ label: "Azure", reason: "no Reader", apps: true }],
      activeOnly: true,
    });
    expect(s.toProtect).toHaveLength(1);
    expect(s.gaps).toEqual([{ label: "Azure", reason: "no Reader" }]);
    expect(s.activeOnly).toBe(true);
  });
});
