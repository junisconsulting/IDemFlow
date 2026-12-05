import { describe, expect, it } from "vitest";
import { protectionBanner } from "@/components/tiering/protection/protectionBanner";
import { FIX, type ProtectionRow, type SourceNote, type T0Protection } from "@/lib/tiering/t0Protection";

const protectedGroup: ProtectionRow = {
  kind: "group",
  id: "g",
  displayName: "G",
  tier: "t0",
  listedBecause: ["Conditional Access: P (included)"],
  roleAssignment: { state: "yes" },
  hardDeletion: { state: "yes" },
  findings: [],
  hints: [],
};
const unprotectedGroup: ProtectionRow = { ...protectedGroup, id: "u", roleAssignment: { state: "no" }, findings: [FIX.group] };
const azureReading: SourceNote = { label: "Groups with Azure rights that control access or take over an identity at a management group", reason: "Reading Azure Resource Graph…", pending: true };

const banner = (rows: ProtectionRow[], notes: SourceNote[] = []) => protectionBanner({ rows, notes, activeOnly: false, preconditions: { findings: [], otherGroups: 0, syncedGroups: 0, notes: [] } } satisfies T0Protection);

describe("protectionBanner", () => {
  it("says it is still reading, at severity info, while any source is pending (decision 94)", () => {
    expect(banner([protectedGroup], [azureReading])).toMatchObject({ title: "Still reading — results are not complete yet", severity: "info" });
    expect(banner([unprotectedGroup], [azureReading]).severity).toBe("info");
  });

  it("calls every listed object protected only once every source is read", () => {
    expect(banner([protectedGroup])).toEqual({
      title: "Every listed T0 object is protected",
      severity: "ok",
      counts: { matches: 1, drift: 0, errors: 0 },
    });
  });

  it("is critical with findings, and a warning when only unknowns or unread sources remain", () => {
    expect(banner([protectedGroup, unprotectedGroup])).toMatchObject({ title: "1 T0-relevant object with findings", severity: "critical" });
    expect(banner([protectedGroup], [{ label: "Admin accounts", reason: "403" }])).toMatchObject({
      title: "No findings among what could be read",
      severity: "warning",
      counts: { matches: 1, drift: 0, errors: 1 },
    });
    const unknownRow: ProtectionRow = { ...protectedGroup, id: "x", hardDeletion: { state: "unknown", reason: "beta property missing" } };
    expect(banner([unknownRow])).toMatchObject({ severity: "warning", counts: { matches: 0, drift: 0, errors: 1 } });
  });
});
