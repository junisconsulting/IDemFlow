import { describe, it, expect } from "vitest";
import { azureLevelRank, tierRank } from "@/lib/tiers";

/** Sort tiers by a rank; wrapped in rows, because Array.sort puts a bare undefined last without asking the comparator. */
function sortBy<T>(tiers: readonly T[], rank: (tier: T) => number): T[] {
  return tiers
    .map((tier) => ({ tier }))
    .sort((a, b) => rank(a.tier) - rank(b.tier))
    .map((row) => row.tier);
}

describe("tierRank", () => {
  it("sorts by privilege, then Unclassified, and Unknown last (decision 95)", () => {
    expect(sortBy([undefined, "t2", null, "t0", "t1"] as const, tierRank)).toEqual(["t0", "t1", "t2", null, undefined]);
  });
});

describe("azureLevelRank", () => {
  it("sorts Azure Level 0 to 2 on their own scale, then Unclassified", () => {
    expect(sortBy(["1", null, "0", "2"] as const, azureLevelRank)).toEqual(["0", "1", "2", null]);
  });
});
