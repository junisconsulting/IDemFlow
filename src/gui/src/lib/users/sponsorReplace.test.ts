import { describe, expect, it } from "vitest";
import { planSponsorReplace } from "./sponsorReplace";

describe("planSponsorReplace", () => {
  it("replaces the one shown sponsor", () => {
    expect(planSponsorReplace(["a"], ["a"], "n")).toEqual({ add: true, remove: ["a"] });
  });

  it("removes every shown sponsor when several were confirmed", () => {
    expect(planSponsorReplace(["a", "b"], ["a", "b"], "n")).toEqual({
      add: true,
      remove: ["a", "b"],
    });
  });

  it("refuses to remove a sponsor the admin was never shown", () => {
    expect(planSponsorReplace(["a", "b"], ["a"], "n")).toBeNull();
  });

  it("keeps the new sponsor when it already is one, and does not re-add it", () => {
    expect(planSponsorReplace(["a", "n"], ["a", "n"], "n")).toEqual({
      add: false,
      remove: ["a"],
    });
  });

  it("only adds when the guest has no sponsor", () => {
    expect(planSponsorReplace([], [], "n")).toEqual({ add: true, remove: [] });
  });
});
