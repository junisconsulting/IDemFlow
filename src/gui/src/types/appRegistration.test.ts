import { describe, it, expect } from "vitest";
import {
  APP_TIER_OPTIONS,
  appTier,
  appTierRank,
  appTierText,
  grantedByAppId,
  grantedPermissionsOf,
  requestedNotGranted,
} from "@/types/appRegistration";
import type { AppPermission } from "@/types/appRegistration";

// Microsoft Graph app role ids
const ROLE_MANAGEMENT_RW = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
const USER_READ_ALL = "df021288-bdef-4463-88db-98f22de89214";

const permission = (tier: AppPermission["tier"], appRoleId = ROLE_MANAGEMENT_RW): AppPermission => ({
  name: "RoleManagement.ReadWrite.Directory",
  type: "Application",
  resourceDisplayName: "Microsoft Graph",
  tier,
  appRoleId,
});

const delegated: AppPermission = {
  name: "Directory.AccessAsUser.All",
  type: "Delegated",
  resourceDisplayName: "Microsoft Graph",
  tier: null,
};

describe("appTier", () => {
  it("is the highest tier of the application permissions", () => {
    expect(appTier([permission("t2"), permission("t0"), permission("t1")])).toBe("t0");
    expect(appTier([permission("t2"), permission("t1")])).toBe("t1");
    expect(appTier([permission("t2")])).toBe("t2");
  });

  it("ranks Unclassified above T2: an untiered permission may be more than T2", () => {
    expect(appTier([permission("t2"), permission(null)])).toBeNull();
    expect(appTier([permission("t1"), permission(null)])).toBe("t1");
    expect(appTier([permission(null)])).toBeNull();
  });

  it("ranks Unknown right below T0: an unread API may hold T0", () => {
    expect(appTier([permission("t1"), permission(undefined)])).toBeUndefined();
    expect(appTier([permission("t0"), permission(undefined)])).toBe("t0");
  });

  it("ignores delegated permissions: none without an application permission", () => {
    expect(appTier([])).toBe("none");
    expect(appTier([delegated])).toBe("none");
    expect(appTier([delegated, permission("t1")])).toBe("t1");
  });
});

describe("appTierText", () => {
  it("writes the Tier column's filter values, '—' last", () => {
    expect(appTierText([permission("t0")])).toBe("T0");
    expect(appTierText([permission(null)])).toBe("Unclassified");
    expect(appTierText([permission(undefined)])).toBe("Unknown");
    expect(appTierText([delegated])).toBe("—");
    expect(APP_TIER_OPTIONS).toEqual(["T0", "Unknown", "T1", "Unclassified", "T2", "—"]);
  });

  it("sorts permissions in the expanded rows by the same rank", () => {
    const sorted = (["t2", null, "t1", undefined, "t0"] as const)
      .map((t) => permission(t))
      .sort((a, b) => appTierRank(a.tier) - appTierRank(b.tier))
      .map((p) => p.tier);
    expect(sorted).toEqual(["t0", undefined, "t1", null, "t2"]);
  });
});

describe("granted permissions of app registrations", () => {
  const sps = [
    { appId: "app-a", permissions: [permission("t0"), delegated] },
    { appId: "app-b", permissions: [delegated] },
  ];

  it("keys each service principal's application permissions by appId, delegated left out", () => {
    const granted = grantedByAppId(sps);
    expect(granted.get("app-a")).toEqual([permission("t0")]);
    expect(granted.get("app-b")).toEqual([]);
    // An app registration without a service principal finds no entry: nothing granted.
    expect(granted.get("app-without-sp")).toBeUndefined();
  });

  it("lists requested application permissions without a grant as requested only", () => {
    const requested = [permission("t0"), permission("t2", USER_READ_ALL), delegated];
    expect(requestedNotGranted(requested, [permission("t0")])).toEqual([permission("t2", USER_READ_ALL)]);
    expect(requestedNotGranted(requested, [])).toEqual([permission("t0"), permission("t2", USER_READ_ALL)]);
  });

  it("matches a grant by app role id, so an unnamed permission still finds it", () => {
    const unnamed = { ...permission(undefined), name: ROLE_MANAGEMENT_RW };
    expect(requestedNotGranted([unnamed], [permission("t0")])).toEqual([]);
  });
});

describe("grantedPermissionsOf", () => {
  const grants = grantedByAppId([{ appId: "app-a", permissions: [permission("t0")] }]);
  const app = (appId: string, registrationStatus: "enabled" | "deleted" = "enabled") => ({ appId, registrationStatus });

  it("joins the grants by appId, whatever the service principal's app type", () => {
    expect(grantedPermissionsOf(app("app-a"), grants, true)).toEqual([permission("t0")]);
  });

  it("is none without a service principal, Unknown when one exists that the grants read lacks", () => {
    expect(grantedPermissionsOf(app("app-b"), grants, false)).toEqual([]);
    expect(grantedPermissionsOf(app("app-b"), grants, true)).toBeNull();
  });

  it("is loading while the read loads and Unknown when it failed or cannot run", () => {
    expect(grantedPermissionsOf(app("app-a"), undefined, true)).toBeUndefined();
    expect(grantedPermissionsOf(app("app-a"), null, true)).toBeNull();
  });

  it("is none while the app is deleted, the grants again once restored", () => {
    expect(grantedPermissionsOf(app("app-a", "deleted"), grants, true)).toEqual([]);
    expect(grantedPermissionsOf(app("app-a", "deleted"), undefined, false)).toEqual([]);
    expect(grantedPermissionsOf(app("app-a"), grants, true)).toEqual([permission("t0")]);
  });
});
