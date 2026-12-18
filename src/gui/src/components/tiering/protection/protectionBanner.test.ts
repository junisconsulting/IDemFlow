import { describe, expect, it } from "vitest";
import { protectionBanner } from "@/components/tiering/protection/protectionBanner";
import { type ProtectionRow, type SourceNote, type T0Protection } from "@/lib/tiering/t0Protection";

const protectedGroup: ProtectionRow = {
  kind: "group",
  id: "g",
  displayName: "G",
  tier: "t0",
  listedBecause: ["Conditional Access: P (included)"],
  roleAssignment: { state: "yes" },
  hardDeletion: { state: "yes" },
};
const unprotectedGroup: ProtectionRow = { ...protectedGroup, id: "u", roleAssignment: { state: "no" } };
const azureReading: SourceNote = { label: "Groups with Azure rights that control access or take over an identity at a management group", reason: "Reading Azure Resource Graph…", pending: true };

const banner = (rows: ProtectionRow[], notes: SourceNote[] = []) => protectionBanner({ rows, notes, activeOnly: false, preconditions: { findings: [], otherGroups: 0, syncedGroups: 0, notes: [] } } satisfies T0Protection);

describe("protectionBanner", () => {
  it("says it is still reading, at severity info, while any source is pending (decision 94)", () => {
    expect(banner([protectedGroup], [azureReading])).toEqual({ title: "Still reading — results are not complete yet", severity: "info" });
    expect(banner([unprotectedGroup], [azureReading]).severity).toBe("info");
  });

  it("calls every listed object protected only once every source is read, and carries no counts (spec t0-protection-tasks, decision 22)", () => {
    expect(banner([protectedGroup])).toEqual({ title: "Every listed T0 object is protected", severity: "ok" });
  });

  it("is critical only for an open takeover path, and a warning for Hard Deletion Protection alone (decision 21)", () => {
    const noHardDeletion: ProtectionRow = { ...protectedGroup, id: "h", hardDeletion: { state: "no" } };
    expect(banner([protectedGroup, unprotectedGroup, noHardDeletion])).toEqual({ title: "1 object without protection by role assignment", severity: "critical" });
    expect(banner([noHardDeletion, { ...noHardDeletion, id: "h2" }])).toEqual({ title: "2 T0 objects without Hard Deletion Protection", severity: "warning" });
    // A T1 account's missing Hard Deletion Protection is a hint, not a banner finding.
    const t1Hint: ProtectionRow = { ...protectedGroup, kind: "user", id: "t1", tier: "t1", hardDeletion: { state: "no" } };
    expect(banner([t1Hint]).severity).toBe("ok");
  });

  it("is a warning when only unknowns or unread sources remain", () => {
    expect(banner([protectedGroup], [{ label: "Admin accounts", reason: "403" }])).toEqual({ title: "No findings among what could be read", severity: "warning" });
    const unknownRow: ProtectionRow = { ...protectedGroup, id: "x", hardDeletion: { state: "unknown", reason: "beta property missing" } };
    expect(banner([unknownRow])).toEqual({ title: "No findings among what could be read", severity: "warning" });
  });
});
