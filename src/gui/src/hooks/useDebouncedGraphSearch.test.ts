import { describe, expect, it } from "vitest";
import { searchTerm } from "@/hooks/useDebouncedGraphSearch";

describe("searchTerm", () => {
  it("cuts at a # and drops quotes, so the minimum length counts what is sent", () => {
    expect(searchTerm("#")).toBe("");
    expect(searchTerm("ab#EXT#@contoso.onmicrosoft.com")).toBe("ab");
    expect(searchTerm('"ab"')).toBe("ab");
  });
});
