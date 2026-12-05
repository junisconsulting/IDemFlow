/** Tests for the active-filter chip text (getFilterSummary). */
import { expect, it } from "vitest";
import { getFilterSummary } from "@/components/data-table/DataTableActiveFilters";

it("words a text-with-empty filter as its text or its empty label, never as an object", () => {
  // Wave 2, 2026-12-04: the Users page's sponsor chip read "[object Object]".
  const meta = { filterVariant: "text-with-empty", emptyLabel: "No sponsor" } as const;
  expect(getFilterSummary(meta, { text: "jane", showEmptyOnly: false })).toBe("jane");
  expect(getFilterSummary(meta, { text: "", showEmptyOnly: true })).toBe("No sponsor");
  expect(getFilterSummary(meta, { text: "a".repeat(25), showEmptyOnly: false })).toBe(`${"a".repeat(20)}...`);
});
