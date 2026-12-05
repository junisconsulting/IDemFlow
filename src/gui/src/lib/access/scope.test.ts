import { describe, it, expect } from "vitest";
import { parseDirectoryScope } from "@/lib/access/scope";

describe("parseDirectoryScope", () => {
  it("treats '/' as tenant-wide", () => {
    expect(parseDirectoryScope("/")).toEqual({ level: "tenant" });
  });

  it("extracts the AU id from an administrativeUnits scope", () => {
    expect(
      parseDirectoryScope("/administrativeUnits/11111111-2222-3333-4444-555555555555"),
    ).toEqual({
      level: "administrativeUnit",
      administrativeUnitId: "11111111-2222-3333-4444-555555555555",
    });
  });

  it("falls back to 'other' for app-scoped or unrecognised scopes", () => {
    expect(parseDirectoryScope("/00000000-0000-0000-0000-000000000000")).toEqual({
      level: "other",
    });
  });

  it("does not classify a trailing-slash-only AU scope as an AU", () => {
    expect(parseDirectoryScope("/administrativeUnits/")).toEqual({ level: "other" });
  });
});
