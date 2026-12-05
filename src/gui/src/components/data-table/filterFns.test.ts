import { describe, it, expect } from "vitest";
import type { Row } from "@tanstack/react-table";
import { WITHOUT_DELETED, dateRangeFilterFn, deletedHiddenMessage } from "@/components/data-table/filterFns";
import { fromLocalDay, toLocalDay } from "@/lib/dateUtils";

describe("deletedHiddenMessage", () => {
  it("names the hidden recycle bin while the default Status filter is on", () => {
    expect(deletedHiddenMessage(WITHOUT_DELETED)).toMatch(/Deleted objects are hidden/);
  });

  it("keeps the default text once deleted objects are shown again", () => {
    expect(deletedHiddenMessage(undefined)).toBeUndefined();
    expect(deletedHiddenMessage([])).toBeUndefined();
    expect(deletedHiddenMessage(["deleted"])).toBeUndefined();
  });
});

describe("dateRangeFilterFn (B69)", () => {
  // A row whose only column holds this ISO timestamp.
  const row = (iso: string | null) => ({ getValue: () => iso }) as unknown as Row<unknown>;
  const range = (from: string | null, to: string | null) => ({ from, to, includeNever: false });
  // Local moments, so the pins hold in every time zone the suite runs in.
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).toISOString();

  it("keeps a whole local day at both ends, and nothing beyond", () => {
    expect(dateRangeFilterFn(row(at(16, 0, 1)), "c", range("2026-10-16", "2026-10-16"))).toBe(true);
    expect(dateRangeFilterFn(row(at(16, 23, 59)), "c", range("2026-10-16", "2026-10-16"))).toBe(true);
    expect(dateRangeFilterFn(row(at(15, 23, 59)), "c", range("2026-10-16", null))).toBe(false);
    expect(dateRangeFilterFn(row(at(17, 0, 1)), "c", range(null, "2026-10-16"))).toBe(false);
  });

  it("reads the picked day back as the same day", () => {
    expect(toLocalDay(new Date(2026, 9, 16))).toBe("2026-10-16");
    expect(fromLocalDay("2026-10-16").getDate()).toBe(16);
  });
});
