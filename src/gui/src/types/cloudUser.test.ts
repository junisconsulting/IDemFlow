import { describe, it, expect } from "vitest";
import { adminReasons, getAccountCategory, type AdminRoles, type CloudUser } from "@/types/cloudUser";

/** Only the fields the category reads. */
function user(userPrincipalName: string, userType: "Member" | "Guest", id = userPrincipalName): CloudUser {
  return { id, userPrincipalName, userType } as CloudUser;
}

/** Roles read, nobody holding one, unless given. */
function roles(holders: Record<string, string[]> = {}): AdminRoles {
  return { state: "ok", reasons: new Map(Object.entries(holders)), gaps: [], activeOnly: false, extraUsers: [] };
}
const NONE = roles();

describe("getAccountCategory", () => {
  it("calls a member Unknown, never Cloud Member, while the admin-account suffixes are unread", () => {
    expect(getAccountCategory(user("max_admin@contoso.com", "Member"), null, NONE)).toBe("Unknown");
    expect(getAccountCategory(user("max@contoso.com", "Member"), null, NONE)).toBe("Unknown");
  });

  it("keeps a guest a Guest while the suffixes are unread", () => {
    expect(getAccountCategory(user("eve_fabrikam.com#EXT#@contoso.com", "Guest"), null, NONE)).toBe("Guest");
  });

  it("classifies by the configured suffixes once they are read", () => {
    expect(getAccountCategory(user("max_adm@contoso.com", "Member"), ["_adm"], NONE)).toBe("Admin Account");
    expect(getAccountCategory(user("max@contoso.com", "Member"), ["_adm"], NONE)).toBe("Cloud Member");
  });

  // ADR 0027: a T0/T1 role makes an admin account, whatever the name or type
  it("calls a role holder an admin account without the suffix, even a guest, even before the suffixes are read", () => {
    const r = roles({ max: ["T0 role Global Administrator (eligible)"], eve: ["T1 role User Administrator (active)"] });
    expect(getAccountCategory(user("max@contoso.com", "Member", "max"), ["_adm"], r)).toBe("Admin Account");
    expect(getAccountCategory(user("max@contoso.com", "Member", "max"), null, r)).toBe("Admin Account");
    expect(getAccountCategory(user("eve_fabrikam.com#EXT#@contoso.com", "Guest", "eve"), ["_adm"], r)).toBe("Admin Account");
  });

  it("calls an account without the suffix Unknown while the roles load, and falls back to the suffix once they failed", () => {
    const loading: AdminRoles = { state: "loading" };
    expect(getAccountCategory(user("max@contoso.com", "Member", "max"), ["_adm"], loading)).toBe("Unknown");
    expect(getAccountCategory(user("eve_fabrikam.com#EXT#@contoso.com", "Guest"), ["_adm"], loading)).toBe("Unknown");
    expect(getAccountCategory(user("max_adm@contoso.com", "Member"), ["_adm"], loading)).toBe("Admin Account");
    const failed: AdminRoles = { state: "failed", reason: "403" };
    expect(getAccountCategory(user("max@contoso.com", "Member", "max"), ["_adm"], failed)).toBe("Cloud Member");
    expect(getAccountCategory(user("max_adm@contoso.com", "Member"), ["_adm"], failed)).toBe("Admin Account");
  });
});

describe("adminReasons", () => {
  it("names the roles, else the name suffix, else nothing", () => {
    const r = roles({ max: ["T0 role Global Administrator (active)"], ann: ["T1 role User Administrator (eligible)"] });
    expect(adminReasons(user("max@contoso.com", "Member", "max"), ["_adm"], r)).toEqual(["T0 role Global Administrator (active)"]);
    // Both: the roles only
    expect(adminReasons(user("ann_adm@contoso.com", "Member", "ann"), ["_adm"], r)).toEqual(["T1 role User Administrator (eligible)"]);
    expect(adminReasons(user("bob_adm@contoso.com", "Member"), ["_adm"], r)).toEqual(["Name suffix"]);
    expect(adminReasons(user("bob@contoso.com", "Member"), ["_adm"], r)).toEqual([]);
    expect(adminReasons(user("bob_adm@contoso.com", "Member"), null, r)).toEqual([]);
  });
});
