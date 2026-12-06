import { describe, it, expect } from "vitest";
import { adminRolesFrom } from "@/lib/users/adminRoles";
import type { ProtectionRow, SourceNote, T0Protection } from "@/lib/tiering/t0Protection";

/** T0 Protection with the given rows and notes. */
function protection(rows: Partial<ProtectionRow>[], notes: SourceNote[] = [], activeOnly = false): T0Protection {
  return { rows: rows.map((r) => ({ kind: "user", listedBecause: [], ...r })), notes, activeOnly } as unknown as T0Protection;
}

describe("adminRolesFrom (ADR 0027)", () => {
  it("takes every account row with its reasons, duplicates dropped, and no group or app", () => {
    const roles = adminRolesFrom(
      protection([
        { id: "u1", tier: "t0", listedBecause: ["T0 role Global Administrator (active)", "T0 role Global Administrator (active)"] },
        { id: "u2", tier: "t1", listedBecause: ["Through grp-x (member): T1 role User Administrator (eligible)"] },
        { id: "g1", kind: "group", listedBecause: ["Azure: Owner at Tenant Root Group"] },
      ]),
    );
    expect(roles.state === "ok" && [...roles.reasons]).toEqual([
      ["u1", ["T0 role Global Administrator (active)"]],
      ["u2", ["Through grp-x (member): T1 role User Administrator (eligible)"]],
    ]);
  });

  it("fails when the account rows are unread, counts partial account notes as gaps and ignores all other notes", () => {
    expect(adminRolesFrom(protection([], [{ label: "Admin accounts", reason: "403", accounts: "unread" }]))).toEqual({
      state: "failed",
      reason: "Admin accounts: 403",
    });
    const roles = adminRolesFrom(
      protection(
        [],
        [
          { label: "Eligible role assignments", reason: "500", accounts: "partial" },
          { label: "Groups with Azure rights", reason: "Reading…", pending: true },
          { label: "T0 groups by naming convention", reason: "Settings unreadable" },
        ],
        true,
      ),
    );
    expect(roles).toMatchObject({ state: "ok", gaps: ["Eligible role assignments: 500"], activeOnly: true, extraUsers: [] });
  });
});
