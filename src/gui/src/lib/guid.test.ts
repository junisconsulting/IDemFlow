/**
 * Tests for isGuid (src/lib/guid.ts). The directory-object name lookup
 * sends only what passes it: one keyword value in the batch makes
 * `POST /directoryObjects/getByIds` reject the whole request.
 */
import { describe, it, expect } from "vitest";
import { isGuid } from "@/lib/guid";

describe("isGuid", () => {
  it("accepts object ids in either case", () => {
    expect(isGuid("62e90394-69f5-4237-9190-012177145e10")).toBe(true);
    expect(isGuid("62E90394-69F5-4237-9190-012177145E10")).toBe(true);
  });

  it("rejects the keyword values Conditional Access keeps next to ids", () => {
    for (const keyword of ["All", "None", "GuestsOrExternalUsers", ""]) {
      expect(isGuid(keyword)).toBe(false);
    }
  });
});
