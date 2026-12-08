import { describe, it, expect } from "vitest";
import { buildDashboard, buildRows, lowerBound, olderThanDays, type DashboardInput, type Level, type Metric, type StatusTileId } from "@/lib/dashboard/tiles";
import type { AppPermission, AppRegistration } from "@/types/appRegistration";
import type { EnterpriseApp } from "@/types/enterpriseApp";
import type { CloudUser } from "@/types/cloudUser";
import type { EnrichedGroup } from "@/hooks/useGroups";
import type { ProtectionRow, T0Protection } from "@/lib/tiering/t0Protection";
import type { Automation, DriftCheckResult, T0HolderEntry } from "@/types/automation";
import { formatDate, formatDateTime } from "@/lib/dateUtils";
import type { AccountMethods, AuthMethod } from "@/lib/users/signInMethods";

const NOW = new Date("2026-11-28T12:00:00Z");

/** ISO timestamp N days before NOW (negative: after). */
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const T0_PERMISSION: AppPermission = { name: "RoleManagement.ReadWrite.Directory", type: "Application", resourceDisplayName: "Microsoft Graph", tier: "t0", appRoleId: "r1" };
const T1_PERMISSION: AppPermission = { name: "User.ReadWrite.All", type: "Application", resourceDisplayName: "Microsoft Graph", tier: "t1", appRoleId: "r2" };

/** An owned, recently used app registration with granted permissions read. */
function app(overrides: Partial<AppRegistration> = {}): AppRegistration {
  return {
    id: "app",
    appId: "appid",
    displayName: "App",
    createdDateTime: ago(400),
    signInAudience: "AzureADMyOrg",
    tags: [],
    notes: null,
    serviceManagementReference: null,
    homepage: null,
    credentials: [],
    owners: [{ id: "o", displayName: "Owner", userPrincipalName: "owner@contoso.com" }],
    permissions: [],
    grantedPermissions: [],
    registrationStatus: "enabled",
    lastActivity: { lastActivityDateTime: ago(1), breakdown: [] },
    ...overrides,
  };
}

/** An enabled member that signed in yesterday, sponsors settled. */
function user(overrides: Partial<CloudUser> = {}): CloudUser {
  return {
    id: "u",
    displayName: "User",
    userPrincipalName: "user@contoso.com",
    givenName: null,
    surname: null,
    accountEnabled: true,
    userType: "Member",
    createdDateTime: ago(400),
    signInActivity: { lastSignInDateTime: ago(1), lastNonInteractiveSignInDateTime: null },
    externalUserState: null,
    companyName: null,
    jobTitle: null,
    department: null,
    mail: null,
    sponsors: [],
    relationsSettled: true,
    userStatus: "enabled",
    deletedDateTime: null,
    ...overrides,
  };
}

/** A third-party enterprise app with an owner. */
function sp(overrides: Partial<EnterpriseApp> = {}): EnterpriseApp {
  return {
    id: "sp",
    appId: "spid",
    displayName: "Vendor",
    servicePrincipalType: "Application",
    appType: "thirdParty",
    owners: [{ id: "o", displayName: "Owner", userPrincipalName: "owner@contoso.com" }],
    permissions: [],
    ...overrides,
  } as EnterpriseApp;
}

/** A group with an owner and a valid name. */
function group(overrides: Partial<EnrichedGroup> = {}): EnrichedGroup {
  return {
    id: "g",
    displayName: "grp-persona-x",
    isAssignableToRole: false,
    createdDateTime: ago(100),
    isManaged: true,
    parsed: { valid: true },
    owners: [{ id: "o", displayName: "Owner", userPrincipalName: null, mail: null }],
    ...overrides,
  } as EnrichedGroup;
}

/** An enabled Dry Run automation of a template. */
function automation(templateId: string, overrides: Partial<Automation> = {}): Automation {
  return { id: templateId, name: templateId, templateId, status: "enabled", executionMode: "dry-run", parameters: {}, lastRunStatus: null, lastRunAt: null, ...overrides } as Automation;
}

/** A T0 Protection row. */
function row(overrides: Partial<ProtectionRow>): ProtectionRow {
  return {
    kind: "user",
    id: "r",
    displayName: "Row",
    tier: "t0",
    listedBecause: [],
    roleAssignment: { state: "yes" },
    hardDeletion: { state: "yes" },
    findings: [],
    hints: [],
    ...overrides,
  };
}

/** Every source read and empty, jobs not deployed. */
function input(overrides: Partial<DashboardInput> = {}): DashboardInput {
  return {
    now: NOW,
    t0: { state: "ok", value: { rows: [], notes: [], activeOnly: false } as unknown as T0Protection },
    appRegistrations: { state: "ok", value: [] },
    appActivity: { state: "ok" },
    enterpriseApps: { state: "ok", value: [] },
    users: { state: "ok", value: [] },
    adminAccountSuffixes: { state: "ok", value: ["_eadm"] },
    adminRoles: { state: "ok", reasons: new Map(), gaps: [], activeOnly: false, extraUsers: [] },
    adminSignInMethods: { state: "ok", value: new Map() },
    groups: { state: "ok", value: [] },
    jobs: { state: "ok", value: { automations: [], templates: [] } },
    homeTenantActive: true,
    ...overrides,
  };
}

/** One row as read, by id. */
function rowOf(read: DashboardInput, id: string): Metric {
  return buildRows(read).find((r) => r.id === id)!;
}

/** The count of a read row, or its state. */
function count(m: Metric): number | string {
  return m.state === "ok" ? m.count : m.state;
}

/** One level of "Needs attention". */
const levelOf = (read: DashboardInput, level: Level) => buildDashboard(read).levels.find((l) => l.level === level)!;

/** One status tile. */
const tileOf = (read: DashboardInput, id: StatusTileId) => buildDashboard(read).tiles.find((t) => t.id === id)!;

/** A credential expiring N days from NOW (negative: expired). */
const cred = (inDays: number, displayName = "key") => ({
  type: "Secret" as const,
  displayName,
  keyId: `${displayName}${inDays}`,
  startDateTime: null,
  expiryDateTime: ago(-inDays),
  status: "active" as const,
});

/** Jobs with these automations. */
const jobsWith = (automations: Automation[]): DashboardInput["jobs"] => ({ state: "ok", value: { automations, templates: [] } });

describe("olderThanDays (ui-refocus decision 18b)", () => {
  it("needs the date at least N+1 calendar days back", () => {
    // Local times, so the pin holds in every time zone the suite runs in.
    const now = new Date(2026, 10, 28, 12);
    expect(olderThanDays(new Date(2026, 7, 30, 0, 1).toISOString(), 90, now)).toBe(false); // 90 days back
    expect(olderThanDays(new Date(2026, 7, 29, 23, 59).toISOString(), 90, now)).toBe(true); // 91 days back
  });
});

describe("rows and levels (decisions 10, 11, 21)", () => {
  it("lists every kind of finding in decision 11's order and level", () => {
    expect(buildRows(input()).map((r) => `${r.level}:${r.id}`)).toEqual([
      "critical:t0Unprotected",
      "critical:t0AppsWithoutOwner",
      "critical:t0EnterpriseAppsWithoutOwner",
      "high:expiredCredentials",
      "high:credentialsWithin7Days",
      "high:failedJobs",
      "high:configurationDrift",
      "high:newT0Holders",
      "high:adminsWithoutPasskey",
      "high:inactiveAdmins",
      "high:inactiveT0Apps",
      "high:t0CredentialsExpiringSoon",
      "cleanup:inactiveApps",
      "cleanup:neverSignedIn",
      "cleanup:inactiveGuests",
      "cleanup:pendingGuests",
      "cleanup:appsWithoutOwner",
      "cleanup:enterpriseAppsWithoutOwner",
      "cleanup:groupsWithoutOwner",
      "cleanup:guestsWithoutSponsor",
      "cleanup:namingViolations",
      "cleanup:credentialsExpiringSoon",
    ]);
  });

  it("leaves out both 8-to-N rows when the expiry window is 7 days or less", () => {
    const jobs = jobsWith([automation("app-credential-expiry", { parameters: { reminderDays: "7, 1" } })]);
    const ids = buildRows(input({ jobs })).map((r) => r.id);
    expect(ids).not.toContain("credentialsExpiringSoon");
    expect(ids).not.toContain("t0CredentialsExpiringSoon");
  });

  it("reads a complete empty tenant as all clear, with no notice", () => {
    const d = buildDashboard(input());
    expect(d.levels.map((l) => [l.level, l.rows.length, l.loading, l.complete])).toEqual([
      ["critical", 0, false, true],
      ["high", 0, false, true],
      ["cleanup", 0, false, true],
    ]);
    expect(d.notice).toEqual([]);
    expect(d.tiles.map((t) => t.state)).toEqual(["allGood", "allGood", "allGood", "allGood", "allGood"]);
  });

  it("never shows a level as clear while a source loads or failed", () => {
    expect(levelOf(input({ appRegistrations: { state: "loading" } }), "high")).toMatchObject({ loading: true, complete: false });
    expect(levelOf(input({ groups: { state: "failed", reason: "Graph answered 500" } }), "cleanup")).toMatchObject({
      loading: false,
      complete: false,
    });
  });

  it("keeps a level from turning green while one of its rows holds objects it could not judge", () => {
    const read = input({ groups: { state: "ok", value: [group({ id: "a" }), group({ id: "b", owners: null })] } });
    expect(rowOf(read, "groupsWithoutOwner")).toMatchObject({ state: "ok", count: 0, unknown: 1 });
    expect(levelOf(read, "cleanup").complete).toBe(false);
    // Owners still being read keep the row loading.
    expect(rowOf(input({ groups: { state: "ok", value: [group({ owners: undefined })] } }), "groupsWithoutOwner").state).toBe("loading");
  });

  it("shows only rows with findings, with their verb", () => {
    const read = input({ groups: { state: "ok", value: [group({ id: "a", owners: [] })] } });
    expect(levelOf(read, "cleanup").rows.map((r) => [r.id, r.verb, r.link])).toEqual([["groupsWithoutOwner", "Assign owner", "/groups?owners=none"]]);
  });
});

describe("Unused rows", () => {
  it("reports refused sign-in activity as refused, naming the role, and as one notice line for every row it hits", () => {
    const read = input({ users: { state: "ok", value: [user({ signInActivity: undefined, userType: "Guest" })] } });
    const m = rowOf(read, "neverSignedIn");
    expect(m.state).toBe("refused");
    expect(m.state === "refused" && m.reason).toContain("Reports Reader");
    const notice = buildDashboard(read).notice.filter((c) => c.reason.includes("Reports Reader"));
    expect(notice).toHaveLength(1);
    expect(notice[0].retry).toBeUndefined();
  });

  it("counts inactive apps by the job's threshold and never-used apps, and raises T0 apps to a row of their own", () => {
    const apps = [
      app({ id: "old", lastActivity: { lastActivityDateTime: ago(70), breakdown: [] } }),
      app({ id: "never", lastActivity: null }),
      app({ id: "new", lastActivity: null, createdDateTime: ago(10) }),
      app({ id: "recent", lastActivity: { lastActivityDateTime: ago(10), breakdown: [] } }),
      app({ id: "deleted", lastActivity: null, registrationStatus: "deleted" }),
      app({ id: "t0", lastActivity: null, grantedPermissions: [T0_PERMISSION] }),
    ];
    const read = input({
      appRegistrations: { state: "ok", value: apps },
      jobs: jobsWith([automation("inactive-app-notifications", { parameters: { inactivityThresholdDays: 60 } })]),
    });
    const m = rowOf(read, "inactiveApps");
    expect(m).toMatchObject({ state: "ok", count: 2, threshold: "> 60 days", link: "/app-registrations?usage=inactive:60" });
    // Worst first: never used, then the oldest use.
    expect(m.state === "ok" && m.entries.map((e) => e.id)).toEqual(["never", "old"]);
    expect(rowOf(read, "inactiveT0Apps")).toMatchObject({ count: 1, link: "/app-registrations?usage=inactive:60&tier=t0" });
  });

  it("calls an old value unknown once an activity source failed", () => {
    const read = input({
      appRegistrations: { state: "ok", value: [app({ lastActivity: null }), app({ id: "b" })] },
      appActivity: { state: "failed", reason: "Report throttled" },
    });
    expect(rowOf(read, "inactiveApps")).toMatchObject({ state: "ok", count: 0, unknown: 1, gaps: [{ reason: "Report throttled" }] });
    expect(buildDashboard(read).notice).toContainEqual({ reason: "Report throttled", retry: "apps" });
  });

  it("counts inactive guests as Inactive Guest Cleanup does and pending ones by their threshold, linking into the Users tabs", () => {
    const users = [
      user({ id: "inactive", userType: "Guest", signInActivity: { lastSignInDateTime: ago(200), lastNonInteractiveSignInDateTime: ago(95) } }),
      user({ id: "active", userType: "Guest", signInActivity: { lastSignInDateTime: ago(200), lastNonInteractiveSignInDateTime: ago(5) } }),
      user({ id: "never", userType: "Guest", signInActivity: null, externalUserState: "PendingAcceptance", createdDateTime: ago(40) }),
      user({ id: "fresh", userType: "Guest", signInActivity: null, externalUserState: "PendingAcceptance", createdDateTime: ago(10) }),
      // Never signed in, created long ago: idle by its creation date
      user({ id: "oldNever", userType: "Guest", signInActivity: null, createdDateTime: ago(200) }),
      user({ id: "disabled", userType: "Guest", signInActivity: null, createdDateTime: ago(300), userStatus: "disabled" }),
    ];
    const read = input({ users: { state: "ok", value: users } });
    const m = rowOf(read, "inactiveGuests");
    expect(m).toMatchObject({ count: 2, link: "/users?type=guest&signin=idle:90&status=enabled" });
    expect(m.state === "ok" && m.entries.map((e) => e.id)).toEqual(["oldNever", "inactive"]);
    expect(rowOf(read, "pendingGuests")).toMatchObject({ count: 1, link: "/users?type=guestPending" });
    expect(count(rowOf(read, "neverSignedIn"))).toBe(3);
  });

  it("counts a guest created exactly N days ago without a sign-in as not yet idle (ui-refocus decision 18b)", () => {
    const users = [user({ id: "edge", userType: "Guest", signInActivity: null, createdDateTime: "2026-08-30T23:00:00Z" })];
    expect(count(rowOf(input({ users: { state: "ok", value: users } }), "inactiveGuests"))).toBe(0);
  });

  it("leaves out an account without a creation date, as the Users list and Inactive Guest Cleanup do", () => {
    const users = [
      user({ id: "guest", userType: "Guest", signInActivity: null, createdDateTime: null as unknown as string }),
      user({ id: "pending", userType: "Guest", signInActivity: null, externalUserState: "PendingAcceptance", createdDateTime: null as unknown as string }),
      user({ id: "member", signInActivity: null, createdDateTime: null as unknown as string }),
    ];
    const read = input({ users: { state: "ok", value: users } });
    expect(count(rowOf(read, "inactiveGuests"))).toBe(0);
    expect(count(rowOf(read, "pendingGuests"))).toBe(0);
    expect(count(rowOf(read, "neverSignedIn"))).toBe(0);
  });

  it("waits for the jobs before counting by a threshold", () => {
    expect(rowOf(input({ jobs: { state: "loading" } }), "inactiveGuests").state).toBe("loading");
  });
});

describe("app tiers (decisions 12, 13, 24)", () => {
  it("keeps every app row loading until the granted permissions are read", () => {
    const read = input({ appRegistrations: { state: "ok", value: [app({ owners: [], grantedPermissions: undefined, credentials: [cred(-3)] })] } });
    for (const id of ["t0AppsWithoutOwner", "expiredCredentials", "credentialsWithin7Days", "inactiveApps", "appsWithoutOwner", "credentialsExpiringSoon"])
      expect(rowOf(read, id).state, id).toBe("loading");
  });

  it("calls an app whose grants failed unknown in Critical, keeps it in Clean up, and names the gap", () => {
    const read = input({ appRegistrations: { state: "ok", value: [app({ owners: [], grantedPermissions: null }), app({ id: "b" })] } });
    expect(rowOf(read, "t0AppsWithoutOwner")).toMatchObject({ state: "ok", count: 0, unknown: 1 });
    expect(count(rowOf(read, "appsWithoutOwner"))).toBe(1);
    expect(levelOf(read, "critical").complete).toBe(false);
    expect(levelOf(read, "high").complete).toBe(false);
    expect(buildDashboard(read).notice.map((c) => c.reason)).toContain(
      "The granted permissions of some app registrations could not be read, so their tier is unknown."
    );
  });

  it("keeps Critical and High from turning green while some grants are unread, even without a finding", () => {
    // Owned and recently used: no row holds it, yet its tier is unknown.
    const read = input({ appRegistrations: { state: "ok", value: [app({ grantedPermissions: null })] } });
    expect(levelOf(read, "critical")).toMatchObject({ rows: [], complete: false });
    expect(levelOf(read, "high")).toMatchObject({ rows: [], complete: false });
    expect(buildDashboard(read).notice).toEqual([
      { reason: "The granted permissions of some app registrations could not be read, so their tier is unknown.", retry: "apps" },
    ]);
  });

  it("puts an ownerless T0 app in Critical only, turning the Tier 0 tile red", () => {
    const read = input({
      appRegistrations: { state: "ok", value: [app({ id: "t0", owners: [], grantedPermissions: [T0_PERMISSION] }), app({ id: "plain", owners: [] })] },
      enterpriseApps: { state: "ok", value: [sp({ id: "vendor", owners: [], permissions: [T0_PERMISSION] })] },
    });
    expect(rowOf(read, "t0AppsWithoutOwner")).toMatchObject({ count: 1, link: "/app-registrations?owners=none&tier=t0" });
    expect(rowOf(read, "t0EnterpriseAppsWithoutOwner")).toMatchObject({ count: 1, link: "/enterprise-applications?owners=none&tier=t0" });
    expect(rowOf(read, "appsWithoutOwner")).toMatchObject({ count: 1 });
    expect(count(rowOf(read, "enterpriseAppsWithoutOwner"))).toBe(0);
    expect(tileOf(read, "tier0")).toMatchObject({ state: "findings", level: "critical", count: 2 });
  });
});

describe("Without-an-owner rows (ui-refocus decision 12a)", () => {
  it("counts third-party apps only, and an owner service principal as an owner", () => {
    const sps = [
      sp({ id: "ownerless", owners: [] }),
      sp({ id: "spOwned", owners: [{ id: "x", displayName: "Automation SP", userPrincipalName: "" }] }),
      sp({ id: "mi", appType: "managedIdentity", owners: [] }),
      sp({ id: "mine", appType: "myOrg", owners: [] }),
    ];
    expect(count(rowOf(input({ enterpriseApps: { state: "ok", value: sps } }), "enterpriseAppsWithoutOwner"))).toBe(1);
  });

  it("lists the most privileged ownerless app first", () => {
    const apps = [app({ id: "plain", displayName: "A", owners: [] }), app({ id: "t1", displayName: "B", owners: [], grantedPermissions: [T1_PERMISSION] })];
    const m = rowOf(input({ appRegistrations: { state: "ok", value: apps } }), "appsWithoutOwner");
    expect(m.state === "ok" && m.entries.map((e) => e.id)).toEqual(["t1", "plain"]);
  });

  it("keeps a guest's sponsor loading until its read settled, then unknown", () => {
    expect(rowOf(input({ users: { state: "ok", value: [user({ userType: "Guest", sponsors: undefined, relationsSettled: false })] } }), "guestsWithoutSponsor").state).toBe("loading");
    expect(rowOf(input({ users: { state: "ok", value: [user({ userType: "Guest", sponsors: undefined })] } }), "guestsWithoutSponsor").state).toBe("failed");
  });

  it("counts naming violations as a Clean up finding of the Without-an-owner tile", () => {
    const read = input({ groups: { state: "ok", value: [group({ parsed: { valid: false } as EnrichedGroup["parsed"] })] } });
    expect(rowOf(read, "namingViolations")).toMatchObject({ count: 1, verb: "Rename" });
    expect(tileOf(read, "owners")).toMatchObject({ state: "findings", level: "cleanup", count: 1 });
  });
});

describe("credential rows (decisions 11, 19)", () => {
  it("splits expired, within 7 days and 8 to N days by the soonest credential, with their own links", () => {
    const apps = [
      app({ id: "expired", credentials: [cred(-3)] }),
      // Its soonest credential decides: within 7 days only, not also 8 to N.
      app({ id: "soon", credentials: [cred(5), cred(20, "other")] }),
      app({ id: "later", credentials: [cred(20)] }),
      app({ id: "far", credentials: [cred(40)] }),
      app({ id: "t0", credentials: [cred(20)], grantedPermissions: [T0_PERMISSION] }),
    ];
    const read = input({ appRegistrations: { state: "ok", value: apps } });
    expect(rowOf(read, "expiredCredentials")).toMatchObject({ count: 1, link: "/app-registrations?credentials=expired" });
    expect(rowOf(read, "credentialsWithin7Days")).toMatchObject({ count: 1, link: "/app-registrations?credentials=expiring:7" });
    const soon = rowOf(read, "credentialsExpiringSoon");
    expect(soon).toMatchObject({ count: 1, threshold: "in 8 to 30 days", link: "/app-registrations?credentials=expiring:30" });
    expect(soon.state === "ok" && soon.entries[0]).toMatchObject({ id: "later" });
    expect(rowOf(read, "t0CredentialsExpiringSoon")).toMatchObject({ count: 1, link: "/app-registrations?credentials=expiring:30&tier=t0" });
  });
});

/** The sign-in methods read of the given accounts (spec admin-passkey-read): methods, or an outcome. */
function methods(byId: Record<string, AuthMethod[] | AccountMethods>): DashboardInput["adminSignInMethods"] {
  return {
    state: "ok",
    value: new Map(Object.entries(byId).map(([id, m]) => [id, Array.isArray(m) ? { state: "read" as const, methods: m } : m])),
  };
}
const fido2 = (passkeyType: string): AuthMethod => ({ "@odata.type": "#microsoft.graph.fido2AuthenticationMethod", passkeyType });
const password: AuthMethod = { "@odata.type": "#microsoft.graph.passwordAuthenticationMethod" };

describe("admin-account rows (ui-refocus decision 14)", () => {
  it("counts admin accounts without any passkey and inactive ones, with the context line", () => {
    const users = [
      user({ id: "a", userPrincipalName: "a_eadm@contoso.com", signInActivity: { lastSignInDateTime: ago(30), lastNonInteractiveSignInDateTime: ago(20) } }),
      user({ id: "b", userPrincipalName: "b_eadm@contoso.com", signInActivity: null }),
      user({ id: "c", userPrincipalName: "c_eadm@contoso.com", signInActivity: { lastSignInDateTime: ago(30), lastNonInteractiveSignInDateTime: null }, userStatus: "disabled" }),
      user({ id: "m", userPrincipalName: "member@contoso.com" }),
    ];
    // a's synced passkey counts (spec admin-passkey-read, decision 5); b has a password only; c is disabled, never read
    const read = input({ users: { state: "ok", value: users }, adminSignInMethods: methods({ a: [password, fido2("synced")], b: [password] }) });
    expect(rowOf(read, "adminsWithoutPasskey")).toMatchObject({ count: 1, link: "/users?type=admin&passkey=none" });
    // a: latest sign-in 20 days ago > 14; b never signed in; c disabled
    expect(rowOf(read, "inactiveAdmins")).toMatchObject({ count: 1, threshold: "> 14 days", link: "/users?type=admin&signin=inactive:14&status=enabled" });
    // admin-account-detection decision 22: the disabled c is not counted
    expect(tileOf(read, "adminAccounts")).toMatchObject({ level: "high", count: 2, context: "2 admin accounts" });
  });

  // ADR 0027: a T0/T1 role makes an admin account, a synced holder included
  it("counts office and synced accounts with a T0/T1 role like suffix accounts", () => {
    const users = [
      user({ id: "o", userPrincipalName: "office@contoso.com", signInActivity: { lastSignInDateTime: ago(30), lastNonInteractiveSignInDateTime: null } }),
      user({ id: "m", userPrincipalName: "member@contoso.com" }),
    ];
    const synced = user({ id: "s", userPrincipalName: "synced@contoso.com", synced: true });
    const adminRoles = {
      state: "ok" as const,
      reasons: new Map([["o", ["T0 role Global Administrator (eligible)"]], ["s", ["T1 role User Administrator (active)"]]]),
      gaps: [],
      activeOnly: false,
      extraUsers: [synced],
    };
    const read = input({ users: { state: "ok", value: users }, adminRoles, adminSignInMethods: methods({ o: [fido2("deviceBound")], s: [] }) });
    expect(rowOf(read, "adminsWithoutPasskey")).toMatchObject({ count: 1 });
    expect(rowOf(read, "inactiveAdmins")).toMatchObject({ count: 1 });
    expect(tileOf(read, "adminAccounts")).toMatchObject({ context: "2 admin accounts" });
    // The synced holder joins the admin rows only
    expect(rowOf(read, "neverSignedIn")).toMatchObject({ count: 0 });
  });

  it("shows the admin rows as unknown when the role read listed nobody, and as a lower bound when it may miss some", () => {
    const failed = input({ adminRoles: { state: "failed", reason: "Admin accounts: 403" } });
    expect(rowOf(failed, "inactiveAdmins")).toMatchObject({ state: "failed", reason: "T0 Protection: Admin accounts: 403", retry: "t0" });
    expect(rowOf(failed, "adminsWithoutPasskey")).toMatchObject({ state: "failed", retry: "t0" });
    expect(tileOf(failed, "adminAccounts").context).toBeUndefined();

    const users = [user({ id: "a", userPrincipalName: "a_eadm@contoso.com", signInActivity: { lastSignInDateTime: ago(30), lastNonInteractiveSignInDateTime: null } })];
    const partial = input({
      users: { state: "ok", value: users },
      adminRoles: { state: "ok", reasons: new Map(), gaps: ["The members of grp-x: 500"], activeOnly: false, extraUsers: [] },
    });
    expect(rowOf(partial, "inactiveAdmins")).toMatchObject({ state: "ok", count: 1, gaps: [{ reason: "The members of grp-x: 500" }] });
    expect(tileOf(partial, "adminAccounts").context).toBe("1+ admin account");

    expect(rowOf(input({ adminRoles: { state: "loading" } }), "inactiveAdmins").state).toBe("loading");
  });

  it("counts an admin account that could not be read as unknown, never as without a passkey", () => {
    const users = ["a", "b", "c", "d"].map((id) => user({ id, userPrincipalName: `${id}_eadm@contoso.com` }));
    const refused = { state: "unknown" as const, reason: "Needs Global Reader, Privileged Authentication Administrator or Global Administrator.", refused: true };
    const throttled = { state: "unknown" as const, reason: "Microsoft throttled the read. Try again." };
    // a: refused, b: throttled, c: not in the read, d: a password only
    const read = input({ users: { state: "ok", value: users }, adminSignInMethods: methods({ a: refused, b: throttled, d: [password] }) });
    expect(rowOf(read, "adminsWithoutPasskey")).toMatchObject({
      state: "ok",
      count: 1,
      unknown: 3,
      gaps: [{ reason: refused.reason, refused: true }, { reason: throttled.reason }, { reason: "Not read yet. Try again." }],
    });
    expect(lowerBound(rowOf(read, "adminsWithoutPasskey"))).toMatch(/^At least 1; 3 could not be judged/);
  });

  it("names a refused read in the notice without a retry", () => {
    const reason = "Needs the permission UserAuthenticationMethod.Read.All (admin consent).";
    const read = input({ adminSignInMethods: { state: "refused", reason } });
    expect(rowOf(read, "adminsWithoutPasskey")).toMatchObject({ state: "refused", reason: `Admin account passkeys: ${reason}` });
    expect(buildDashboard(read).notice).toEqual([{ reason: `Admin account passkeys: ${reason}` }]);
  });

  it("follows the users read when it fails, since the passkey read never starts then, and offers to retry it", () => {
    const read = input({ users: { state: "failed", reason: "Throttled" }, adminSignInMethods: { state: "loading" } });
    expect(rowOf(read, "adminsWithoutPasskey")).toMatchObject({ state: "failed", reason: "Users: Throttled", retry: "users" });
    expect(buildDashboard(read).notice).toEqual([{ reason: "Users: Throttled", retry: "users" }]);
  });

  it("waits for the admin-account suffixes, and names them without a retry when they cannot be read", () => {
    expect(rowOf(input({ adminAccountSuffixes: { state: "loading" } }), "inactiveAdmins").state).toBe("loading");
    const read = input({ adminAccountSuffixes: { state: "failed", reason: "Settings unreadable." } });
    expect(rowOf(read, "inactiveAdmins")).toMatchObject({ state: "failed", reason: "Settings unreadable." });
    expect(buildDashboard(read).notice).toEqual([{ reason: "Settings unreadable." }]);
  });
});

describe("failed jobs (decision 34)", () => {
  it("lists failed runs of any job, frozen ones included, on no tile", () => {
    const read = input({ jobs: jobsWith([automation("permission-watch", { id: "pw", name: "Permission Watch", lastRunStatus: "failed" })]) });
    expect(rowOf(read, "failedJobs")).toMatchObject({ count: 1, verb: "View run", tile: null });
    expect(levelOf(read, "high").rows.map((r) => r.id)).toEqual(["failedJobs"]);
  });

  it("never counts a switched-off job whose last run failed (ui-refocus decision 15b)", () => {
    const read = input({ jobs: jobsWith([automation("permission-watch", { id: "pw", status: "disabled", lastRunStatus: "failed" })]) });
    expect(count(rowOf(read, "failedJobs"))).toBe(0);
  });

  it("hands the Automate card the jobs, or why they are unknown", () => {
    expect(buildDashboard(input()).automate).toMatchObject({ state: "ok", value: { live: 0 } });
    expect(buildDashboard(input({ jobs: { state: "refused", reason: "needs IDemFlow Operator" } })).automate).toEqual({
      state: "refused",
      reason: "needs IDemFlow Operator",
    });
  });
});

describe("configuration drift (spec drift-signal, decisions 6-11a)", () => {
  /** A drifted check of the last result. */
  const check = (overrides: Partial<DriftCheckResult> = {}): DriftCheckResult => ({
    categoryId: "ca",
    categoryName: "Conditional Access",
    resourceKey: "k",
    name: "Break-glass exclusions",
    severity: "high",
    findings: 1,
    since: ago(3),
    ...overrides,
  });
  /** A check that could not be read and was never seen drifting. */
  const unread = (categoryName: string): DriftCheckResult =>
    check({ categoryName, resourceKey: categoryName, severity: null, findings: 0, since: null, unreadable: true });
  /** A switched-on drift report, hourly, whose last result is these checks, checked at NOW unless overridden. */
  const driftJob = (checks: DriftCheckResult[], overrides: Partial<Automation> = {}, checkedAt = NOW.toISOString()) =>
    automation("baseline-drift-report", {
      id: "drift",
      name: "Baseline Drift Report",
      schedule: { frequency: "hourly", everyHours: 1, timeUtc: 0 },
      driftResult: { checkedAt, checks },
      ...overrides,
    });
  const drift = (read: DashboardInput) => rowOf(read, "configurationDrift");
  /** The checked time as the row writes it for a check today. */
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  it("counts drifted checks, names them worst first then oldest, and says since when and when it was checked", () => {
    const read = input({
      jobs: jobsWith([
        driftJob([
          check({ resourceKey: "a", name: "Low", severity: "low", findings: 4, since: ago(10) }),
          check({ resourceKey: "b", name: "Newer critical", severity: "critical", since: ago(2) }),
          check({ categoryName: "Authentication Methods", resourceKey: "c", name: "SMS", severity: "critical", since: ago(5) }),
        ]),
      ]),
    });
    const row = drift(read);
    expect(row).toMatchObject({ state: "ok", count: 3, verb: "Review", link: "/configuration", level: "high", tile: null });
    expect(row.state === "ok" && row.entries.map((e) => e.name)).toEqual([
      "Authentication Methods · SMS",
      "Conditional Access · Newer critical",
      "Conditional Access · Low",
    ]);
    // The oldest "since" of all drifted checks, not only the first named.
    expect(row.detail).toBe(`since ${formatDate(ago(10))} · checked ${hhmm(NOW.toISOString())}`);
    expect(lowerBound(row)).toBeUndefined();
    expect(levelOf(read, "high").rows.map((r) => r.id)).toEqual(["configurationDrift"]);
  });

  it("stands directly after the failed jobs", () => {
    const read = input({ jobs: jobsWith([driftJob([check()], { lastRunStatus: "failed", lastRunAt: ago(0) })]) });
    expect(levelOf(read, "high").rows.map((r) => r.id)).toEqual(["failedJobs", "configurationDrift"]);
  });

  it("writes the date of a check that was not today", () => {
    const checkedAt = ago(1);
    const read = input({ jobs: jobsWith([driftJob([check()], { schedule: { frequency: "daily", timeUtc: 0 } }, checkedAt)]) });
    expect(drift(read).detail).toBe(`since ${formatDate(ago(3))} · checked ${formatDateTime(checkedAt)}`);
  });

  it("shows no row, and keeps nothing from turning green, without a job, switched off, before the first run or without drift", () => {
    for (const automations of [
      [],
      [driftJob([check()], { status: "disabled" })],
      [driftJob([], { driftResult: undefined })],
      [driftJob([])],
    ]) {
      const read = input({ jobs: jobsWith(automations) });
      expect(drift(read)).toMatchObject({ state: "ok", count: 0, gaps: [] });
      expect(levelOf(read, "high")).toMatchObject({ rows: [], complete: true });
    }
  });

  it("shows no row and no notice line while another tenant is active", () => {
    const read = input({ homeTenantActive: false, jobs: jobsWith([driftJob([check(), unread("PIM")])]) });
    expect(drift(read)).toMatchObject({ state: "ok", count: 0, gaps: [] });
    expect(buildDashboard(read).notice).toEqual([]);
  });

  it("takes the newest result among the switched-on jobs", () => {
    const read = input({
      jobs: jobsWith([
        driftJob([check({ name: "Off" })], { id: "off", status: "disabled" }, ago(-1)),
        driftJob([check({ name: "Older" })], { id: "older" }, ago(0.02)),
        driftJob([check({ name: "Newest" })], { id: "newest" }, ago(0.01)),
      ]),
    });
    const row = drift(read);
    expect(row.state === "ok" && row.entries.map((e) => e.name)).toEqual(["Conditional Access · Newest"]);
  });

  it("keeps showing the last result when the last run failed", () => {
    const read = input({ jobs: jobsWith([driftJob([check()], { lastRunStatus: "failed", lastRunAt: ago(0) })]) });
    expect(count(drift(read))).toBe(1);
    expect(count(rowOf(read, "failedJobs"))).toBe(1);
  });

  it("counts a lower bound while a check could not be read, names its category in the notice without a retry, and keeps High grey", () => {
    const read = input({ jobs: jobsWith([driftJob([check({ unreadable: true }), unread("PIM"), unread("PIM")])]) });
    const row = drift(read);
    expect(count(row)).toBe(1);
    expect(lowerBound(row)).toBe("At least 1; part of the data could not be read.");
    expect(buildDashboard(read).notice).toEqual([
      { reason: "Drift check: Conditional Access could not be read." },
      { reason: "Drift check: PIM could not be read." },
    ]);
    expect(levelOf(read, "high").complete).toBe(false);
  });

  it("shows no row but the notice line when nothing drifted and a check could not be read", () => {
    const read = input({ jobs: jobsWith([driftJob([unread("PIM")])]) });
    expect(levelOf(read, "high")).toMatchObject({ rows: [], complete: false });
    expect(buildDashboard(read).notice).toEqual([{ reason: "Drift check: PIM could not be read." }]);
  });

  it("names a result older than twice its interval without a retry, keeping the row and its exact count", () => {
    const checkedAt = ago(0.1); // 2.4 hours, an hourly job
    const read = input({ jobs: jobsWith([driftJob([check()], {}, checkedAt)]) });
    expect(buildDashboard(read).notice).toEqual([{ reason: `Drift check has not run since ${formatDateTime(checkedAt)}.` }]);
    expect(count(drift(read))).toBe(1);
    expect(lowerBound(drift(read))).toBeUndefined();
    expect(levelOf(read, "high").complete).toBe(false);
    // Within twice the interval, and a manual job, never stale.
    expect(buildDashboard(input({ jobs: jobsWith([driftJob([check()], {}, ago(0.08))]) })).notice).toEqual([]);
    const manual = driftJob([check()], { schedule: { frequency: "manual", timeUtc: 0 } }, ago(30));
    expect(buildDashboard(input({ jobs: jobsWith([manual]) })).notice).toEqual([]);
  });

  it("follows the jobs read while it loads, failed or was refused", () => {
    expect(drift(input({ jobs: { state: "loading" } })).state).toBe("loading");
    expect(drift(input({ jobs: { state: "refused", reason: "needs IDemFlow Operator" } }))).toMatchObject({ state: "refused" });
    expect(drift(input({ jobs: { state: "failed", reason: "Backend returned 500" } }))).toMatchObject({ state: "failed", retry: "jobs" });
  });
});

describe("new T0 holders (spec t0-rights-watch, decisions 12-15)", () => {
  /** A new holder of a T0 right, found a day ago. */
  const holder = (overrides: Partial<T0HolderEntry> = {}): T0HolderEntry => ({
    key: "ga|alice|direct",
    holder: "Alice",
    holderType: "user",
    right: "Global Administrator",
    path: "Direct",
    grantedBy: "Bob",
    foundAt: ago(1),
    ...overrides,
  });
  /** A switched-on T0 Rights Watch every 15 minutes, whose last result holds these holders, checked at NOW unless overridden. */
  const watchJob = (entries: T0HolderEntry[], overrides: Partial<Automation> = {}, checkedAt = NOW.toISOString(), unreadable: string[] = []) =>
    automation("t0-rights-watch", {
      id: "watch",
      name: "T0 Rights Watch",
      schedule: { frequency: "quarterHourly", timeUtc: 0 },
      t0WatchResult: { checkedAt, entries, unreadable },
      ...overrides,
    });
  const holders = (read: DashboardInput) => rowOf(read, "newT0Holders");
  const names = (m: Metric) => (m.state === "ok" ? m.entries.map((e) => e.name) : m.state);
  /** The checked time as the row writes it for a check today. */
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  it("counts the new holders of the last 7 days, newest first, at High on the Tier 0 tile, and says when it was checked", () => {
    const read = input({
      jobs: jobsWith([
        watchJob([
          holder({ key: "a", holder: "Old", foundAt: ago(7.01) }),
          holder({ key: "b", holder: "Edge", foundAt: ago(7) }),
          holder({ key: "c", holder: "New", holderType: "app", right: "RoleManagement.ReadWrite.Directory", path: "Application permission", grantedBy: null, foundAt: ago(0.1) }),
        ]),
      ]),
    });
    const row = holders(read);
    expect(row).toMatchObject({ state: "ok", count: 2, verb: "Review", link: "/tiering/protection", level: "high", tile: "tier0" });
    expect(names(row)).toEqual(["New · RoleManagement.ReadWrite.Directory · Application permission", "Edge · Global Administrator · Direct"]);
    expect(row.detail).toBe(`checked ${hhmm(NOW.toISOString())}`);
    expect(lowerBound(row)).toBeUndefined();
  });

  it("writes the date of a check that was not today", () => {
    const checkedAt = ago(1);
    const read = input({ jobs: jobsWith([watchJob([holder()], { schedule: { frequency: "daily", timeUtc: 0 } }, checkedAt)]) });
    expect(holders(read).detail).toBe(`checked ${formatDateTime(checkedAt)}`);
  });

  it("stands directly after configuration drift, and the Tier 0 tile counts it as High", () => {
    const drift = automation("baseline-drift-report", {
      id: "drift",
      schedule: { frequency: "hourly", everyHours: 1, timeUtc: 0 },
      driftResult: {
        checkedAt: NOW.toISOString(),
        checks: [{ categoryId: "ca", categoryName: "CA", resourceKey: "k", name: "X", severity: "high", findings: 1, since: ago(1) }],
      },
    });
    const read = input({ jobs: jobsWith([drift, watchJob([holder({ key: "a" }), holder({ key: "b", holder: "Carol" })])]) });
    expect(levelOf(read, "high").rows.map((r) => r.id)).toEqual(["configurationDrift", "newT0Holders"]);
    expect(tileOf(read, "tier0")).toMatchObject({ state: "findings", level: "high", count: 2, lowerBound: false, unchecked: false });
  });

  it("leaves the Tier 0 tile critical while a Critical row has findings", () => {
    const protection = { rows: [row({ id: "u1", roleAssignment: { state: "no" } })], notes: [] } as unknown as T0Protection;
    const read = input({ t0: { state: "ok", value: protection }, jobs: jobsWith([watchJob([holder()])]) });
    expect(tileOf(read, "tier0")).toMatchObject({ state: "findings", level: "critical", count: 1 });
  });

  it("shows no row, and keeps nothing from turning green, without a job, switched off, before the first run or without a holder in 7 days", () => {
    for (const automations of [
      [],
      [watchJob([holder()], { status: "disabled" })],
      [watchJob([], { t0WatchResult: undefined })],
      [watchJob([])],
      [watchJob([holder({ foundAt: ago(8) })])],
    ]) {
      const read = input({ jobs: jobsWith(automations) });
      expect(holders(read)).toMatchObject({ state: "ok", count: 0, gaps: [] });
      expect(levelOf(read, "high")).toMatchObject({ rows: [], complete: true });
      expect(tileOf(read, "tier0").state).toBe("allGood");
    }
  });

  it("shows no row and no notice line while another tenant is active", () => {
    const read = input({ homeTenantActive: false, jobs: jobsWith([watchJob([holder()], {}, ago(3), ["PIM for Groups"])]) });
    expect(holders(read)).toMatchObject({ state: "ok", count: 0, gaps: [] });
    expect(buildDashboard(read).notice).toEqual([]);
  });

  it("joins the switched-on watches, each holder once with its newest time, and every path they could not read", () => {
    const read = input({
      jobs: jobsWith([
        watchJob([holder({ key: "off", holder: "Off" })], { id: "off", status: "disabled" }),
        watchJob([holder({ key: "a", holder: "Alice", foundAt: ago(5) }), holder({ key: "b", holder: "Bob", foundAt: ago(2) })], { id: "w1" }, ago(0.005), ["Owners"]),
        watchJob([holder({ key: "a", holder: "Alice", foundAt: ago(1) })], { id: "w2" }, ago(0.004), ["Owners", "PIM for Groups"]),
      ]),
    });
    const row = holders(read);
    expect(names(row)).toEqual(["Alice · Global Administrator · Direct", "Bob · Global Administrator · Direct"]);
    expect(buildDashboard(read).notice).toEqual([
      { reason: "T0 Rights Watch: Owners could not be read." },
      { reason: "T0 Rights Watch: PIM for Groups could not be read." },
    ]);
  });

  it("judges staleness by the newest check and that job's interval", () => {
    // The newest check (every 15 minutes) is fresh; an older daily one does not make it stale.
    const fresh = input({
      jobs: jobsWith([
        watchJob([holder()], { id: "q" }, ago(0.01)),
        watchJob([holder({ key: "x" })], { id: "d", schedule: { frequency: "daily", timeUtc: 0 } }, ago(3)),
      ]),
    });
    expect(buildDashboard(fresh).notice).toEqual([]);
    // The newest check is daily, two days old: stale.
    const stale = input({
      jobs: jobsWith([
        watchJob([holder()], { id: "q" }, ago(2.5)),
        watchJob([holder({ key: "x" })], { id: "d", schedule: { frequency: "daily", timeUtc: 0 } }, ago(2.1)),
      ]),
    });
    expect(buildDashboard(stale).notice).toEqual([{ reason: `T0 Rights Watch has not run since ${formatDateTime(ago(2.1))}.` }]);
  });

  it("counts a lower bound while a path could not be read, names it in the notice without a retry, and keeps High grey", () => {
    const read = input({ jobs: jobsWith([watchJob([holder()], {}, NOW.toISOString(), ["PIM for Groups"])]) });
    const row = holders(read);
    expect(count(row)).toBe(1);
    expect(lowerBound(row)).toBe("At least 1; part of the data could not be read.");
    expect(tileOf(read, "tier0")).toMatchObject({ level: "high", count: 1, lowerBound: true });
    expect(buildDashboard(read).notice).toEqual([{ reason: "T0 Rights Watch: PIM for Groups could not be read." }]);
    expect(levelOf(read, "high").complete).toBe(false);
  });

  it("shows no row but the notice line when no holder is new and a path could not be read", () => {
    const read = input({ jobs: jobsWith([watchJob([], {}, NOW.toISOString(), ["Owners"])]) });
    expect(levelOf(read, "high")).toMatchObject({ rows: [], complete: false });
    expect(tileOf(read, "tier0").state).toBe("incomplete");
    expect(buildDashboard(read).notice).toEqual([{ reason: "T0 Rights Watch: Owners could not be read." }]);
  });

  it("names a result older than twice its interval without a retry, keeping the row and its exact count", () => {
    const checkedAt = ago(0.03); // 43 minutes, a 15-minute job
    const read = input({ jobs: jobsWith([watchJob([holder()], {}, checkedAt)]) });
    expect(buildDashboard(read).notice).toEqual([{ reason: `T0 Rights Watch has not run since ${formatDateTime(checkedAt)}.` }]);
    expect(count(holders(read))).toBe(1);
    expect(lowerBound(holders(read))).toBeUndefined();
    expect(tileOf(read, "tier0")).toMatchObject({ level: "high", count: 1, lowerBound: false });
    expect(levelOf(read, "high").complete).toBe(false);
  });

  it("keeps showing the last result when the last run failed", () => {
    const read = input({ jobs: jobsWith([watchJob([holder()], { lastRunStatus: "failed", lastRunAt: ago(0) })]) });
    expect(count(holders(read))).toBe(1);
    expect(count(rowOf(read, "failedJobs"))).toBe(1);
  });

  it("follows the jobs read while it loads, failed or was refused", () => {
    expect(holders(input({ jobs: { state: "loading" } })).state).toBe("loading");
    expect(holders(input({ jobs: { state: "refused", reason: "needs IDemFlow Operator" } }))).toMatchObject({ state: "refused" });
    expect(holders(input({ jobs: { state: "failed", reason: "Backend returned 500" } }))).toMatchObject({ state: "failed", retry: "jobs" });
  });
});

describe("Tier 0 rows (ui-refocus decision 10)", () => {
  it("counts unprotected T0 accounts with T0 Protection's gaps, and the T0 accounts as context", () => {
    const protection = {
      rows: [
        row({ id: "a" }),
        row({ id: "b", roleAssignment: { state: "no" } }),
        row({ id: "c", roleAssignment: { state: "unknown", reason: "memberOf unread" } }),
        row({ id: "t1", tier: "t1", roleAssignment: { state: "no" } }),
      ],
      notes: [{ label: "Eligible role assignments", reason: "Throttled" }],
    } as unknown as T0Protection;
    const read = input({ t0: { state: "ok", value: protection } });
    expect(rowOf(read, "t0Unprotected")).toMatchObject({
      count: 1,
      unknown: 1,
      gaps: [{ reason: "Eligible role assignments: Throttled" }, { reason: "memberOf unread" }],
    });
    expect(tileOf(read, "tier0")).toMatchObject({ level: "critical", count: 1, context: "3 T0 accounts" });
  });

  it("names a row T0 Protection could not read by its kind, never by its id (UX rule 1)", () => {
    const protection = { rows: [row({ id: "0000-guid", displayName: null, roleAssignment: { state: "no" } })], notes: [] } as unknown as T0Protection;
    const m = rowOf(input({ t0: { state: "ok", value: protection } }), "t0Unprotected");
    expect(m.state === "ok" && m.entries[0].name).toBe("Account that could not be read");
  });

  it("keeps the rows loading while a part is still being read (decision 22)", () => {
    const protection = { rows: [row({ id: "a" })], notes: [{ label: "Naming", reason: "Loading", pending: true }] } as unknown as T0Protection;
    expect(rowOf(input({ t0: { state: "ok", value: protection } }), "t0Unprotected").state).toBe("loading");
  });

  it("puts the Azure sign-in into the notice, never a check (ui-refocus decision 10b)", () => {
    const note = { label: "Groups with Azure rights", reason: "Azure needs you to sign in", signInRequired: true };
    const read = input({ t0: { state: "ok", value: { rows: [row({ id: "a" })], notes: [note] } as unknown as T0Protection } });
    expect(buildDashboard(read).notice).toEqual([
      { reason: "Groups with Azure rights: Azure needs you to sign in", signIn: "/tiering/protection" },
    ]);
    expect(levelOf(read, "critical").complete).toBe(false);
    expect(tileOf(read, "tier0").state).toBe("incomplete");
  });
});

describe("status tiles (decision 28)", () => {
  it("counts distinct objects at the highest level, not the sum of the rows", () => {
    // Never signed in, idle by its creation date, and pending: three Unused rows, one guest.
    const guest = user({ id: "g", userType: "Guest", signInActivity: null, externalUserState: "PendingAcceptance", createdDateTime: ago(200) });
    expect(tileOf(input({ users: { state: "ok", value: [guest] } }), "unused")).toMatchObject({ level: "cleanup", count: 1, unchecked: false });
  });

  it("marks a tile not fully checked when a level above its findings is not complete", () => {
    // Its tier is unknown: counted as inactive in Clean up, unknown in the raised High row.
    const read = input({ appRegistrations: { state: "ok", value: [app({ lastActivity: null, grantedPermissions: null })] } });
    expect(tileOf(read, "unused")).toMatchObject({ state: "findings", level: "cleanup", count: 1, unchecked: true });
  });

  it("marks a count with objects it could not judge as a lower bound, in the row and the tile (decision 23)", () => {
    const read = input({ groups: { state: "ok", value: [group({ id: "a", owners: [] }), group({ id: "b", owners: null })] } });
    expect(lowerBound(rowOf(read, "groupsWithoutOwner"))).toBe("At least 1; 1 could not be judged.");
    expect(tileOf(read, "owners")).toMatchObject({ count: 1, lowerBound: true });
    const exact = input({ groups: { state: "ok", value: [group({ id: "a", owners: [] })] } });
    expect(lowerBound(rowOf(exact, "groupsWithoutOwner"))).toBeUndefined();
    expect(tileOf(exact, "owners").lowerBound).toBe(false);
  });

  it("loads while a read runs and nothing is found, and opens the list of its only row with findings", () => {
    expect(tileOf(input({ users: { state: "loading" } }), "unused").state).toBe("loading");
    const read = input({ groups: { state: "ok", value: [group({ owners: [] })] } });
    expect(tileOf(read, "owners")).toMatchObject({ link: "/groups?owners=none", parts: undefined });
  });

  it("breaks a number spanning several lists down into its rows, each opening its own list", () => {
    const read = input({
      appRegistrations: { state: "ok", value: [app({ id: "a", owners: [] })] },
      groups: { state: "ok", value: [group({ id: "g1", owners: [] }), group({ id: "g2", owners: [] })] },
    });
    expect(tileOf(read, "owners")).toMatchObject({ count: 3, level: "cleanup" });
    expect(tileOf(read, "owners").parts).toEqual([
      { id: "appsWithoutOwner", label: "App registrations without owners", count: 1, link: "/app-registrations?owners=none" },
      { id: "groupsWithoutOwner", label: "Groups without owners", count: 2, link: "/groups?owners=none" },
    ]);
  });
});

describe("notice (decision 25)", () => {
  it("names a failed read once with a retry, however many rows it hits", () => {
    const notice = buildDashboard(input({ appRegistrations: { state: "failed", reason: "Graph answered 500" } })).notice;
    expect(notice).toEqual([{ reason: "Apps: Graph answered 500", retry: "apps" }]);
  });

  it("names a refresh that failed over older data, keeping the rows", () => {
    const read = input({ users: { state: "ok", value: [], refreshFailed: "Throttled" } });
    expect(buildDashboard(read).notice).toEqual([{ reason: "Users could not be reloaded: Throttled", retry: "users" }]);
    expect(rowOf(read, "neverSignedIn").state).toBe("ok");
  });
});
