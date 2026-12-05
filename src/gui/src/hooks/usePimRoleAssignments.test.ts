import { describe, it, expect } from "vitest";
import { summarizePim } from "@/hooks/usePimRoleAssignments";
import type { PimActiveAssignment } from "@/types/pim";

// The permanent count follows T0 Protection: an assigned, never-ending
// role held directly by a user. Activations, end dates, group-inherited
// rows and groups or service principals as holders never count.
describe("summarizePim", () => {
  const row = (over: Partial<PimActiveAssignment>): PimActiveAssignment => ({
    id: "i",
    roleDefinitionId: "role-1",
    principalId: "p",
    directoryScopeId: "/",
    principalType: "user",
    assignmentType: "Assigned",
    memberType: "Direct",
    endDateTime: null,
    ...over,
  });

  it("counts only permanent direct user assignments", () => {
    const summary = summarizePim([], [
      row({}),
      row({ roleDefinitionId: "role-2", assignmentType: "assigned" as PimActiveAssignment["assignmentType"] }),
      row({ endDateTime: "2027-01-01T00:00:00Z" }),
      row({ assignmentType: "Activated", endDateTime: "2026-12-03T10:00:00Z" }),
      row({ memberType: "Group" }),
      row({ principalType: "group" }),
      row({ principalType: "servicePrincipal" }),
      row({ principalType: undefined }),
    ]);
    expect(summary.permanentActive).toBe(2);
    expect(summary.rolesWithPermanentActive).toBe(2);
    expect(summary.currentlyActivated).toBe(1);
    expect(summary.totalActive).toBe(8);
  });
});
