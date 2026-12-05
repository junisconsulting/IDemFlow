import { describe, it, expect } from "vitest";
import type { AppType } from "@/lib/apps/appType";
import {
  assignmentCountSummary,
  enterpriseAppActions,
  isHiddenFromUsers,
  withHideAppTag,
  type EnterpriseAppAction,
} from "@/lib/apps/enterpriseAppActions";

const ADMIN = { isIdemflowAdmin: true, isOwnApp: false, configHold: null };
const app = (appType: AppType, over: Partial<{ assignmentRequired: boolean; tags: string[]; accountEnabled: boolean; applicationHasHideTag: boolean }> = {}) => ({
  appType,
  assignmentRequired: false,
  tags: [] as string[],
  accountEnabled: true,
  ...over,
});
/** action → disabledReason (undefined = available), for compact assertions. */
const menu = (...args: Parameters<typeof enterpriseAppActions>) =>
  Object.fromEntries(enterpriseAppActions(...args).map((i) => [i.action, i.disabledReason])) as Partial<
    Record<EnterpriseAppAction, string | undefined>
  >;

describe("isHiddenFromUsers / withHideAppTag", () => {
  it("detects HideApp by exact match only", () => {
    expect(isHiddenFromUsers(["WindowsAzureActiveDirectoryIntegratedApp", "HideApp"])).toBe(true);
    expect(isHiddenFromUsers([])).toBe(false);
    expect(isHiddenFromUsers(["hideapp", "HideAppX"])).toBe(false);
  });

  it("adds HideApp to an empty list", () => {
    expect(withHideAppTag([], true)).toEqual(["HideApp"]);
    expect(withHideAppTag([], false)).toEqual([]);
  });

  it("keeps every other tag, its order and its case", () => {
    const tags = ["WindowsAzureActiveDirectoryIntegratedApp", "hideapp", "Custom:Tag"];
    expect(withHideAppTag(tags, true)).toEqual([...tags, "HideApp"]);
    expect(withHideAppTag(["A", "HideApp", "b"], false)).toEqual(["A", "b"]);
  });

  it("never duplicates HideApp and is a no-op in the current direction", () => {
    expect(withHideAppTag(["A", "HideApp"], true)).toEqual(["A", "HideApp"]);
    expect(withHideAppTag(["HideApp", "A", "HideApp"], true)).toEqual(["A", "HideApp"]);
    expect(withHideAppTag(["A"], false)).toEqual(["A"]);
  });

  it("does not mutate its input", () => {
    const tags = ["A"];
    withHideAppTag(tags, true);
    expect(tags).toEqual(["A"]);
  });
});

describe("enterpriseAppActions — availability per app type (decision 5)", () => {
  it("third-party: everything available", () => {
    expect(menu(app("thirdParty"), ADMIN)).toEqual({
      requireAssignment: undefined,
      hide: undefined,
      disable: undefined,
      delete: undefined,
      deleteAndNotify: undefined,
    });
  });

  it("my organization: everything but delete, which points to App Registrations", () => {
    const m = menu(app("myOrg"), ADMIN);
    expect(m.requireAssignment).toBeUndefined();
    expect(m.hide).toBeUndefined();
    expect(m.disable).toBeUndefined();
    expect(m.delete).toMatch(/App Registrations/);
    expect(m.deleteAndNotify).toBe(m.delete);
  });

  it("Microsoft: only assignment available", () => {
    const m = menu(app("microsoft"), ADMIN);
    expect(m.requireAssignment).toBeUndefined();
    expect(m.hide).toMatch(/non-Microsoft apps only/);
    expect(m.disable).toBeTruthy();
    expect(m.delete).toMatch(/cannot be deleted/);
    expect(m.deleteAndNotify).toBe(m.delete);
  });

  it("managed identity: everything greyed out", () => {
    const m = menu(app("managedIdentity"), ADMIN);
    expect(m.requireAssignment).toMatch(/no user sign-in/);
    expect(m.hide).toMatch(/no user sign-in/);
    expect(m.disable).toMatch(/Azure resource/);
    expect(m.delete).toMatch(/Azure resource/);
    expect(m.deleteAndNotify).toBe(m.delete);
  });

  it("available items carry no disabledReason key at all", () => {
    expect(enterpriseAppActions(app("thirdParty"), ADMIN).every((i) => !("disabledReason" in i))).toBe(true);
  });
});

describe("enterpriseAppActions — direction (decision 7)", () => {
  it("offers only the direction that changes something, in menu order", () => {
    const order = (a: ReturnType<typeof app>) => enterpriseAppActions(a, ADMIN).map((i) => i.action);
    expect(order(app("thirdParty"))).toEqual(["requireAssignment", "hide", "disable", "delete", "deleteAndNotify"]);
    expect(order(app("thirdParty", { assignmentRequired: true, tags: ["HideApp"], accountEnabled: false }))).toEqual([
      "stopRequiringAssignment",
      "show",
      "enable",
      "delete",
      "deleteAndNotify",
    ]);
  });

  it("keeps the type's reason on the reverse direction too", () => {
    const m = menu(app("managedIdentity", { assignmentRequired: true, tags: ["HideApp"], accountEnabled: false }), ADMIN);
    expect(m.stopRequiringAssignment).toMatch(/no user sign-in/);
    expect(m.show).toMatch(/no user sign-in/);
    expect(m.enable).toMatch(/Azure resource/);
  });
});

describe("enterpriseAppActions — HideApp from the app registration (decision 6)", () => {
  const hidden = app("myOrg", { tags: ["HideApp"] });

  it("greys out Show when the registration carries HideApp", () => {
    expect(menu({ ...hidden, applicationHasHideTag: true }, ADMIN).show).toMatch(/app registration/);
  });

  it("offers Show when the registration does not, or when that is not known", () => {
    expect(menu({ ...hidden, applicationHasHideTag: false }, ADMIN).show).toBeUndefined();
    expect(menu(hidden, ADMIN).show).toBeUndefined();
  });

  it("does not affect Hide, and the type's reason wins", () => {
    expect(menu(app("myOrg", { applicationHasHideTag: true }), ADMIN).hide).toBeUndefined();
    expect(
      menu(app("microsoft", { tags: ["HideApp"], applicationHasHideTag: true }), ADMIN).show,
    ).toMatch(/non-Microsoft apps only/);
  });
});

describe("enterpriseAppActions — IDemFlow Operators (decision 18)", () => {
  it("greys out only Delete & notify owners for a non-admin", () => {
    const m = menu(app("thirdParty"), { isIdemflowAdmin: false, isOwnApp: false, configHold: null });
    expect(m.deleteAndNotify).toMatch(/IDemFlow Admin role/);
    expect(m.delete).toBeUndefined();
    expect(m.requireAssignment).toBeUndefined();
    expect(m.hide).toBeUndefined();
    expect(m.disable).toBeUndefined();
  });

  it("names the app type's reason before the role", () => {
    expect(menu(app("microsoft"), { isIdemflowAdmin: false, isOwnApp: false, configHold: null }).deleteAndNotify).toMatch(/cannot be deleted/);
  });
});

describe("enterpriseAppActions — IDemFlow's own app (B47)", () => {
  it("greys out Require assignment, Disable and Delete; Stop requiring and Enable stay", () => {
    const own = { isIdemflowAdmin: true, isOwnApp: true, configHold: null };
    const m = menu(app("thirdParty"), own);
    expect(m.disable).toMatch(/IDemFlow's own app/);
    expect(m.delete).toMatch(/IDemFlow's own app/);
    expect(m.deleteAndNotify).toMatch(/IDemFlow's own app/);
    expect(m.requireAssignment).toMatch(/IDemFlow's own app/);
    expect(menu(app("thirdParty", { assignmentRequired: true }), own).stopRequiringAssignment).toBeUndefined();
    expect(menu(app("thirdParty", { accountEnabled: false }), own).enable).toBeUndefined();
  });

  it("blocks Disable and Delete on every app while IDemFlow's own apps are not known, saying why", () => {
    const hold = "This instance's settings could not be read, so this waits instead of using the shipped defaults. Refused.";
    const m = menu(app("thirdParty"), { isIdemflowAdmin: true, isOwnApp: null, configHold: hold });
    expect(m.disable).toBe(hold);
    expect(m.delete).toBe(hold);
    expect(m.requireAssignment).toBe(hold);
  });
});

describe("assignmentCountSummary (decisions 8, 9)", () => {
  it("never shows an unread count as 0", () => {
    const s = assignmentCountSummary(null);
    expect(s.severity).toBe("unknown");
    expect(s.text).toMatch(/could not be read/);
    expect(s.text).not.toMatch(/\b0\b|nobody/i);
  });

  it("warns in red when nobody is assigned", () => {
    expect(assignmentCountSummary(0)).toEqual({
      text: "Nobody is assigned to this app: practically nobody can sign in any more.",
      severity: "danger",
    });
  });

  it("states the count in singular and plural", () => {
    expect(assignmentCountSummary(1)).toEqual({ text: "1 user, group or service principal is assigned.", severity: "info" });
    expect(assignmentCountSummary(42)).toEqual({
      text: "42 users, groups and service principals are assigned.",
      severity: "info",
    });
  });
});
