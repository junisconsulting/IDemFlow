import { describe, it, expect } from "vitest";
import { normalizePermissionScope, scopeMatches } from "@/lib/scopes";

describe("normalizePermissionScope", () => {
  it("reduces a resource URI to its bare scope value", () => {
    expect(
      normalizePermissionScope("https://management.azure.com/user_impersonation"),
    ).toBe("user_impersonation");
  });

  it("leaves a plain Graph scope untouched (lower-cased)", () => {
    expect(normalizePermissionScope("User.Read.All")).toBe("user.read.all");
  });

  it("handles the .default form", () => {
    expect(normalizePermissionScope("https://outlook.office365.com/.default")).toBe(
      ".default",
    );
  });
});

describe("scopeMatches", () => {
  it("matches the ARM catalog URI against Entra's bare value (the reported bug)", () => {
    expect(
      scopeMatches(
        "https://management.azure.com/user_impersonation",
        "user_impersonation",
      ),
    ).toBe(true);
  });

  it("matches Exchange.ManageV2 case-insensitively", () => {
    expect(scopeMatches("Exchange.ManageV2", "Exchange.ManageV2")).toBe(true);
    expect(scopeMatches("Exchange.ManageV2", "exchange.managev2")).toBe(true);
  });

  it("still matches ordinary Graph scopes", () => {
    expect(scopeMatches("Directory.Read.All", "Directory.Read.All")).toBe(true);
  });

  it("does not match different permissions", () => {
    expect(scopeMatches("User.Read.All", "User.ReadWrite.All")).toBe(false);
  });
});
