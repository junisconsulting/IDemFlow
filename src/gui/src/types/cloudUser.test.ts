import { describe, it, expect } from "vitest";
import { getAccountCategory, type CloudUser } from "@/types/cloudUser";

/** Only the two fields the category reads. */
function user(userPrincipalName: string, userType: "Member" | "Guest"): CloudUser {
  return { userPrincipalName, userType } as CloudUser;
}

describe("getAccountCategory", () => {
  it("calls a member Unknown, never Cloud Member, while the admin-account suffixes are unread", () => {
    expect(getAccountCategory(user("max_admin@contoso.com", "Member"), null)).toBe("Unknown");
    expect(getAccountCategory(user("max@contoso.com", "Member"), null)).toBe("Unknown");
  });

  it("keeps a guest a Guest while the suffixes are unread", () => {
    expect(getAccountCategory(user("eve_fabrikam.com#EXT#@contoso.com", "Guest"), null)).toBe("Guest");
  });

  it("classifies by the configured suffixes once they are read", () => {
    expect(getAccountCategory(user("max_adm@contoso.com", "Member"), ["_adm"])).toBe("Admin Account");
    expect(getAccountCategory(user("max@contoso.com", "Member"), ["_adm"])).toBe("Cloud Member");
  });
});
