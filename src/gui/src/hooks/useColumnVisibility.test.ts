import { describe, it, expect } from "vitest";
import { mergeVisibility, withFilteredColumnsShown } from "@/hooks/useColumnVisibility";

// The regression this guards: a column added to the defaults AFTER an admin
// last used the Columns menu must still start hidden for that admin. TanStack
// treats a key missing from the visibility state as visible, so dropping the
// defaults would silently show it.
describe("mergeVisibility", () => {
  it("keeps defaults for columns the stored state has never seen", () => {
    // Stored from before `source` existed as a column.
    const stored = { paradigm: false, platform: true };
    expect(mergeVisibility(stored, { source: false, paradigm: false })).toEqual({
      source: false,
      paradigm: false,
      platform: true,
    });
  });

  it("lets an explicit stored choice win over the default", () => {
    // The admin deliberately un-hid a hidden-by-default column.
    expect(mergeVisibility({ source: true }, { source: false })).toEqual({
      source: true,
    });
  });
});

describe("withFilteredColumnsShown", () => {
  it("shows a hidden column while the list is filtered by it, and nothing else", () => {
    const visibility = { sponsor: false, manager: false, mail: true };
    expect(withFilteredColumnsShown(visibility, [{ id: "sponsor", value: "" }])).toEqual({ sponsor: true, manager: false, mail: true });
    expect(withFilteredColumnsShown(visibility, [])).toBe(visibility);
  });
});
