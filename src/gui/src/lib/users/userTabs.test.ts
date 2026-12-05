import { describe, it, expect } from "vitest";
import { tabForTypeFilter, userTabCounts, type TabCountInput } from "@/lib/users/userTabs";
import type { CloudUser } from "@/types/cloudUser";

/** A cloud member, a plain enabled account unless overridden. */
function user(upn: string, overrides: Partial<CloudUser> = {}): CloudUser {
  return {
    id: upn,
    displayName: upn,
    userPrincipalName: upn,
    givenName: null,
    surname: null,
    accountEnabled: true,
    userType: "Member",
    createdDateTime: "2026-01-01T00:00:00Z",
    externalUserState: null,
    companyName: null,
    jobTitle: null,
    department: null,
    mail: null,
    userStatus: "enabled",
    ...overrides,
  } as CloudUser;
}

const USERS = [
  user("anna@contoso.com"),
  user("anna_eadm@contoso.com"),
  user("guest_fabrikam.com#EXT#@contoso.com", { userType: "Guest", externalUserState: "Accepted" }),
  user("pending_fabrikam.com#EXT#@contoso.com", { userType: "Guest", externalUserState: "PendingAcceptance" }),
  user("gone@contoso.com", { userStatus: "deleted" }),
  user("gone-guest_x.com#EXT#@contoso.com", { userType: "Guest", userStatus: "deleted" }),
];

/** Every input read and fine, unless overridden. */
function input(overrides: Partial<TabCountInput> = {}): TabCountInput {
  return {
    users: USERS,
    usersLoading: false,
    usersError: null,
    suffixes: ["_eadm"],
    suffixesError: null,
    ...overrides,
  };
}

describe("tabForTypeFilter", () => {
  it("is All without a Type filter or with an empty one", () => {
    expect(tabForTypeFilter(undefined)).toBe("all");
    expect(tabForTypeFilter([])).toBe("all");
  });

  it("is the tab whose set the filter equals exactly", () => {
    expect(tabForTypeFilter(["Cloud Member"])).toBe("members");
    expect(tabForTypeFilter(["Guest"])).toBe("guests");
    expect(tabForTypeFilter(["Admin Account"])).toBe("admin");
    expect(tabForTypeFilter(["Guest", "Guest"])).toBe("guests");
  });

  it("is no tab for any other filter", () => {
    expect(tabForTypeFilter(["Guest (Pending)"])).toBeNull();
    expect(tabForTypeFilter(["Guest", "Guest (Pending)"])).toBeNull();
    expect(tabForTypeFilter(["Guest", "Admin Account"])).toBeNull();
  });
});

describe("userTabCounts", () => {
  it("counts each type and leaves deleted users out", () => {
    const counts = userTabCounts(input());
    expect(counts.all.text).toBe("4");
    expect(counts.members.text).toBe("1");
    expect(counts.guests.text).toBe("2");
    expect(counts.admin.text).toBe("1");
  });

  it('shows "…" on every tab while the users load', () => {
    const counts = userTabCounts(input({ usersLoading: true, users: [] }));
    expect(Object.values(counts).map((c) => c.text)).toEqual(["…", "…", "…", "…"]);
  });

  it('shows "?" with the reason on every tab when the users read failed, never 0', () => {
    const counts = userTabCounts(input({ usersError: "Directory role required", users: [] }));
    for (const c of Object.values(counts)) expect(c).toEqual({ text: "?", tooltip: "Directory role required" });
  });

  it('keeps Members and Admin accounts at "…" while the suffixes are unread', () => {
    const counts = userTabCounts(input({ suffixes: null }));
    expect(counts.members.text).toBe("…");
    expect(counts.admin.text).toBe("…");
    expect(counts.guests.text).toBe("2");
    expect(counts.all.text).toBe("4");
  });

  it('shows "?" with the settings message on Members and Admin accounts when the suffixes cannot be read', () => {
    const counts = userTabCounts(input({ suffixes: null, suffixesError: "Settings unreadable" }));
    expect(counts.members).toEqual({ text: "?", tooltip: "Settings unreadable" });
    expect(counts.admin).toEqual({ text: "?", tooltip: "Settings unreadable" });
    expect(counts.guests.text).toBe("2");
  });
});
