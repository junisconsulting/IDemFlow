import { describe, expect, it } from "vitest";
import { findCaPolicyReferences } from "@/lib/groups/whereUsed";
import type { CaPolicy } from "@/types/conditionalAccess";

/** Minimal policy factory — tests fill only the user conditions they exercise */
function policy(
  partial: Partial<CaPolicy> & { id: string }
): CaPolicy {
  return {
    displayName: partial.id,
    state: "enabled",
    createdDateTime: "2026-01-01T00:00:00Z",
    modifiedDateTime: "2026-01-01T00:00:00Z",
    conditions: {},
    grantControls: null,
    sessionControls: null,
    ...partial,
  };
}

const GROUP = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

describe("findCaPolicyReferences", () => {
  it("finds policies including the group and reports the usage", () => {
    const refs = findCaPolicyReferences(
      [
        policy({ id: "p1", conditions: { users: { includeGroups: [GROUP] } } }),
        policy({ id: "p2", conditions: { users: { includeGroups: [OTHER] } } }),
      ],
      GROUP
    );
    expect(refs.map((r) => [r.id, r.usage])).toEqual([["p1", "included"]]);
  });

  it("finds policies excluding the group", () => {
    const refs = findCaPolicyReferences(
      [policy({ id: "p1", conditions: { users: { excludeGroups: [GROUP] } } })],
      GROUP
    );
    expect(refs.map((r) => [r.id, r.usage])).toEqual([["p1", "excluded"]]);
  });

  it("yields two rows when a policy both includes and excludes the group", () => {
    const refs = findCaPolicyReferences(
      [
        policy({
          id: "p1",
          conditions: {
            users: { includeGroups: [GROUP], excludeGroups: [GROUP] },
          },
        }),
      ],
      GROUP
    );
    expect(refs.map((r) => r.usage)).toEqual(["included", "excluded"]);
  });

  it("returns nothing for policies without user group conditions", () => {
    const refs = findCaPolicyReferences(
      [policy({ id: "p1" }), policy({ id: "p2", conditions: { users: {} } })],
      GROUP
    );
    expect(refs).toEqual([]);
  });
});
