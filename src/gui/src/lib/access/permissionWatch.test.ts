import { describe, expect, it } from "vitest";
import {
  alertLine,
  countHolders,
  decideWatchFailure,
  decideWatchRun,
  inheritViaActors,
  matchGrantEvent,
  parseWatchSelection,
  removeWatchedRight,
  serializeWatchSelection,
  watchHolderCards,
  watchMailSubject,
  watchRightIds,
} from "@/lib/access/permissionWatch";
import type { GrantActor, RawDirectoryAudit, WatchAlertLine, WatchState } from "@/lib/access/permissionWatch";
import {
  getEntraAppRegistrationUrl,
  getEntraGroupUrl,
  getEntraServicePrincipalUrl,
  getEntraUserUrl,
} from "@/lib/urls";
import type { Holder, PermissionCheckRequest, PermissionCheckRow } from "@/types/permissionCheck";

const NOW = "2026-09-30T12:00:00.000Z";
const EARLIER = "2026-09-30T08:00:00.000Z";

const graphEntry = {
  category: "apiPermissions",
  resource: { id: "graph-sp", appId: "00000003-0000-0000-c000-000000000000", displayName: "Microsoft Graph" },
  permissions: [
    { name: "RoleManagement.ReadWrite.Directory", appRoleIds: ["r1"], hasDelegated: true },
    { name: "Application.ReadWrite.All", appRoleIds: ["r2"], hasDelegated: true },
  ],
} satisfies PermissionCheckRequest;
const roleEntry: PermissionCheckRequest = {
  category: "entraRoles",
  roles: [{ id: "ga", displayName: "Global Administrator", isBuiltIn: true }],
};

/**
 * A Global Administrator row with a real Permission Check key, so the
 * snapshot logic can read its path from the key alone.
 */
const row = (holder: string, extra: Partial<PermissionCheckRow> = {}): PermissionCheckRow => {
  const r: Omit<PermissionCheckRow, "key"> = {
    holder: { id: `holder-${holder}`, displayName: `Holder ${holder}`, kind: "user", subtitle: `${holder}@contoso.com`, isMicrosoft: false, isDisabled: false },
    right: "Global Administrator",
    rightType: "role",
    relation: "direct",
    eligible: false,
    viaEligible: false,
    scope: { level: "tenant", id: "/" },
    tier: "t0",
    ...extra,
  };
  // The same shape as rowKey in permissionCheck.ts.
  const key = [
    r.holder.id,
    r.rightType,
    r.right,
    r.relation,
    r.via ? `${r.via.kind}:${r.via.id}` : "",
    r.eligible ? "e" : "",
    r.viaEligible ? "ve" : "",
    "",
    r.scope?.id ?? "",
  ].join("|");
  return { key, ...r };
};

const GA = "role:Global Administrator";
const context = { rights: [GA], audience: "sec@contoso.com", now: NOW };
const state = (rows: PermissionCheckRow[], extra: Partial<WatchState> = {}): WatchState => ({
  rights: [GA],
  audience: "sec@contoso.com",
  keys: rows.map((r) => r.key),
  gaps: [],
  takenAt: EARLIER,
  failingSince: null,
  ...extra,
});
const read = (rows: PermissionCheckRow[], extra: Partial<Parameters<typeof decideWatchRun>[1]> = {}) => ({
  rows,
  unreadable: [],
  pimStatus: "ok" as const,
  ...extra,
});
const admins = { id: "group-1", displayName: "Admins", kind: "group" as const };
const holder = (id: string, kind: Holder["kind"], subtitle?: string): Holder => ({
  id,
  displayName: `Holder ${id}`,
  kind,
  subtitle,
  isMicrosoft: false,
  isDisabled: false,
});

describe("parseWatchSelection", () => {
  it("reads the stored JSON and keeps well-formed entries only", () => {
    const stored = JSON.stringify([graphEntry, roleEntry, { category: "entraRoles", roles: [] }, { category: "other" }, null]);
    expect(parseWatchSelection(stored)).toEqual([graphEntry, roleEntry]);
  });

  it("treats malformed or empty input as watching nothing", () => {
    expect(parseWatchSelection("{not json")).toEqual([]);
    expect(parseWatchSelection("")).toEqual([]);
    expect(parseWatchSelection(undefined)).toEqual([]);
    expect(parseWatchSelection('{"category":"entraRoles"}')).toEqual([]);
  });
});

describe("serializeWatchSelection", () => {
  it("stores the rights without a tier, also when the picker or an older watch carried one (decision 78)", () => {
    const withTiers = [
      { ...graphEntry, permissions: graphEntry.permissions.map((p) => ({ ...p, tier: "t0" as const })) },
      { ...roleEntry, roles: [{ id: "ga", displayName: "Global Administrator", isBuiltIn: true, tier: "t0" as const }] },
    ];
    const stored = serializeWatchSelection(parseWatchSelection(JSON.stringify(withTiers)));
    expect(stored).not.toContain("tier");
    expect(parseWatchSelection(stored)).toEqual([graphEntry, roleEntry]);
  });
});

describe("removeWatchedRight", () => {
  it("removes one right and keeps the rest of the entry and the other entries", () => {
    expect(removeWatchedRight([graphEntry, roleEntry], 0, 1)).toEqual([
      { ...graphEntry, permissions: [graphEntry.permissions[0]] },
      roleEntry,
    ]);
  });

  it("drops an entry whose last right was removed", () => {
    expect(removeWatchedRight([graphEntry, roleEntry], 1, 0)).toEqual([graphEntry]);
  });
});

describe("watchRightIds", () => {
  it("names each watched right the way rows name it, in a stable order", () => {
    const reordered: PermissionCheckRequest = { ...graphEntry, permissions: [...graphEntry.permissions].reverse() };
    expect(watchRightIds([roleEntry, reordered])).toEqual([
      "api:Application.ReadWrite.All",
      "api:RoleManagement.ReadWrite.Directory",
      GA,
    ]);
  });
});

describe("decideWatchRun", () => {
  it("sends an inventory, not alerts, on the first run", () => {
    const decision = decideWatchRun(null, read([row("a"), row("b")]), context);
    expect(decision.mail).toBe("inventory");
    expect(decision.alerts).toEqual([]);
    expect(decision.nextState).toEqual(state([row("a"), row("b")], { takenAt: NOW }));
  });

  it("alerts on each row the previous run did not have", () => {
    const decision = decideWatchRun(state([row("a")]), read([row("a"), row("b")]), context);
    expect(decision.mail).toBe("alert");
    expect(decision.alerts.map((a) => a.row.holder.id)).toEqual(["holder-b"]);
    expect(decision.alerts[0].mayBeOlder).toBe(false);
  });

  it("sends nothing when nothing is new, and nothing for a removal", () => {
    const decision = decideWatchRun(state([row("a"), row("b")]), read([row("a")]), context);
    expect(decision.mail).toBeNull();
    // A complete run believes the removal.
    expect(decision.nextState.keys).toEqual([row("a").key]);
  });

  it("does not absorb a grant when the recipients change — it still alerts", () => {
    const decision = decideWatchRun(state([row("a")], { audience: "old@contoso.com" }), read([row("a"), row("b")]), context);
    expect(decision.mail).toBe("alert");
    expect(decision.alerts).toHaveLength(1);
  });

  it("confirms a changed configuration with the inventory when nothing is new", () => {
    expect(decideWatchRun(state([row("a")], { audience: "old@contoso.com" }), read([row("a")]), context).mail).toBe("inventory");
    expect(decideWatchRun(state([row("a")], { rights: [] }), read([row("a")]), { ...context, rights: [GA] }).mail).toBe("inventory");
  });

  it("treats the holders of a newly watched right as existing, and still alerts on the rights it watched before", () => {
    const pra = (h: string) => row(h, { right: "Privileged Role Administrator" });
    const decision = decideWatchRun(
      state([row("a")]),
      read([row("a"), row("b"), pra("c")]),
      { ...context, rights: [GA, "role:Privileged Role Administrator"] },
    );
    expect(decision.alerts.map((a) => a.row.holder.id)).toEqual(["holder-b"]);
    expect(decision.nextState.keys).toContain(pra("c").key);
  });

  it("keeps the rows an incomplete run could not see, so they never come back as new", () => {
    const member = row("m", { relation: "member", via: admins });
    const blind = decideWatchRun(state([row("a"), member]), read([row("a")], { unreadable: [admins] }), context);
    expect(blind.mail).toBeNull();
    expect(blind.nextState.keys).toEqual([row("a").key, member.key]);
    expect(blind.nextState.gaps).toEqual(["group-1"]);

    // The path reads again: the member was there all along — no alert.
    expect(decideWatchRun(blind.nextState, read([row("a"), member]), context).mail).toBeNull();
  });

  it("believes a removal an incomplete run could not have hidden, so one gap cannot freeze the snapshot", () => {
    // Admins is unreadable, but the removed direct assignment of b never ran through it.
    const decision = decideWatchRun(state([row("a"), row("b")]), read([row("a")], { unreadable: [admins] }), context);
    expect(decision.nextState.keys).toEqual([row("a").key]);

    // Re-granted later: an alert again.
    expect(decideWatchRun(decision.nextState, read([row("a"), row("b")]), context).mail).toBe("alert");
  });

  it("keeps eligible rows, and only those, while PIM could not be read", () => {
    const eligible = row("e", { eligible: true });
    const decision = decideWatchRun(state([row("a"), row("b"), eligible]), read([row("a")], { pimStatus: "unreadable" }), context);
    expect(decision.nextState.keys).toEqual([row("a").key, eligible.key]);
    expect(decision.nextState.gaps).toEqual(["pim"]);
  });

  it("flags a new row whose path could not be read at the previous run", () => {
    const previous = state([row("a")], { gaps: ["group-1", "pim"] });
    const decision = decideWatchRun(
      previous,
      read([row("a"), row("m", { via: admins, relation: "member" }), row("e", { eligible: true }), row("p")]),
      context,
    );
    const flags = Object.fromEntries(decision.alerts.map((a) => [a.row.holder.id, a.mayBeOlder]));
    expect(flags).toEqual({ "holder-m": true, "holder-e": true, "holder-p": false });
  });

  it("reports recovery, with the grants made while the watch was failing", () => {
    const failing = state([row("a")], { failingSince: EARLIER });
    expect(decideWatchRun(failing, read([row("a")]), context)).toMatchObject({ mail: "recovered", recovered: true });
    const withNew = decideWatchRun(failing, read([row("a"), row("b")]), context);
    expect(withNew).toMatchObject({ mail: "alert", recovered: true });
    expect(withNew.nextState.failingSince).toBeNull();
  });
});

describe("decideWatchFailure", () => {
  it("mails once when failing starts and keeps the snapshot", () => {
    const first = decideWatchFailure(state([row("a")]), NOW);
    expect(first.mail).toBe("failing");
    expect(first.nextState).toEqual(state([row("a")], { failingSince: NOW }));

    const second = decideWatchFailure(first.nextState, "2026-09-30T16:00:00.000Z");
    expect(second.mail).toBeNull();
    expect(second.nextState).toEqual(first.nextState);
  });

  it("starts an empty snapshot when the very first run fails", () => {
    const { mail, nextState } = decideWatchFailure(null, NOW);
    expect(mail).toBe("failing");
    expect(nextState).toMatchObject({ keys: [], rights: [], failingSince: NOW });
  });
});

describe("countHolders", () => {
  it("counts principals, not paths", () => {
    const same = row("a");
    expect(countHolders([same, { ...same, key: "a2", right: "Other" }, row("b")])).toBe(2);
  });
});

describe("matchGrantEvent", () => {
  const holderId = "11111111-1111-1111-1111-111111111111";
  const groupId = "22222222-2222-2222-2222-222222222222";
  const target = row("x", { holder: { ...row("x").holder, id: holderId } });
  const event = (extra: Partial<RawDirectoryAudit>): RawDirectoryAudit => ({
    activityDisplayName: "Add member to role",
    activityDateTime: "2026-09-30T10:00:00Z",
    result: "success",
    initiatedBy: { user: { userPrincipalName: "admin@contoso.com" } },
    targetResources: [{ id: holderId, modifiedProperties: [{ displayName: "Role.DisplayName", newValue: '"Global Administrator"' }] }],
    ...extra,
  });

  it("finds the event that names the holder and the right", () => {
    expect(matchGrantEvent(target, [event({})])).toEqual({
      actor: "admin@contoso.com",
      at: "2026-09-30T10:00:00Z",
      namesRight: true,
      namesVia: false,
    });
  });

  it("ignores an event that names only the holder", () => {
    // Wave 3, 2026-12-04: a new user's dynamic-group add was named as the granter of a T0 role.
    const groupAdd = event({
      activityDisplayName: "Add member to group",
      initiatedBy: { app: { displayName: "Microsoft Teams Services" } },
      targetResources: [{ id: holderId }, { id: groupId, displayName: "All users" }],
    });
    expect(matchGrantEvent(target, [groupAdd])).toBeNull();
  });

  it("finds the holder as a GUID inside a modified property", () => {
    const e = event({
      activityDisplayName: "Add app role assignment to service principal",
      targetResources: [
        {
          id: "resource-sp",
          modifiedProperties: [
            { displayName: "ServicePrincipal.ObjectID", newValue: `"${holderId}"` },
            { displayName: "AppRole.Value", newValue: '"Global Administrator"' },
          ],
        },
      ],
    });
    expect(matchGrantEvent(target, [e])?.actor).toBe("admin@contoso.com");
  });

  it("ignores failed events, other activities and other principals", () => {
    expect(matchGrantEvent(target, [event({ result: "failure" })])).toBeNull();
    expect(matchGrantEvent(target, [event({ activityDisplayName: "Update user" })])).toBeNull();
    expect(matchGrantEvent(target, [event({ targetResources: [{ id: "someone-else" }] })])).toBeNull();
    expect(matchGrantEvent(target, [])).toBeNull();
  });

  it("counts a consent as a grant when its permission list names the right", () => {
    const delegated = { ...target, right: "Mail.Read" };
    const consent = (scope: string) =>
      event({
        activityDisplayName: "Consent to application",
        targetResources: [
          { id: holderId, modifiedProperties: [{ displayName: "ConsentAction.Permissions", newValue: `"[[ConsentType: AllPrincipals, Scope: ${scope}]]"` }] },
        ],
      });
    expect(matchGrantEvent(delegated, [consent("User.Read Mail.Read")])).toMatchObject({ namesRight: true });
    expect(matchGrantEvent(delegated, [consent("User.Read")])).toBeNull();
    expect(matchGrantEvent(delegated, [consent("User.Read Mail.ReadWrite")])).toBeNull();
  });

  it("does not take a broader right whose name contains the row's right", () => {
    const appAdmin = { ...target, right: "Application Administrator" };
    const cloudAppAdmin = event({
      targetResources: [{ id: holderId, modifiedProperties: [{ displayName: "Role.DisplayName", newValue: '"Cloud Application Administrator"' }] }],
    });
    expect(matchGrantEvent(appAdmin, [cloudAppAdmin])).toBeNull();
  });

  it("prefers the event through the row's path object, then the one naming the right, then the newest", () => {
    const viaRow = { ...target, via: { id: groupId, displayName: "Admins", kind: "group" as const } };
    const otherGroup = event({ initiatedBy: { user: { userPrincipalName: "other@contoso.com" } }, activityDateTime: "2026-09-30T11:00:00Z" });
    const throughGroup = event({ targetResources: [{ id: holderId }, { id: groupId }] });
    expect(matchGrantEvent(viaRow, [otherGroup, throughGroup])).toMatchObject({ actor: "admin@contoso.com", namesVia: true });

    const namesRight = event({ activityDateTime: "2026-09-30T09:00:00Z", initiatedBy: { user: { userPrincipalName: "right@contoso.com" } } });
    const holderOnly = event({ activityDateTime: "2026-09-30T11:30:00Z", targetResources: [{ id: holderId }] });
    expect(matchGrantEvent(target, [holderOnly, namesRight])).toMatchObject({
      actor: "right@contoso.com",
      namesRight: true,
      namesVia: false,
    });

    const newest = event({ activityDateTime: "2026-09-30T11:59:00Z", initiatedBy: { user: { userPrincipalName: "late@contoso.com" } } });
    expect(matchGrantEvent(target, [event({}), newest])?.actor).toBe("late@contoso.com");
  });

  it("names an app when no user initiated the change", () => {
    const e = event({ initiatedBy: { app: { displayName: "Provisioning Bot" } } });
    expect(matchGrantEvent(target, [e])?.actor).toBe("Provisioning Bot");
  });
});

describe("alertLine", () => {
  it("words a row the way the mail shows it", () => {
    const line = alertLine(
      { row: row("x", { eligible: true, scope: { level: "administrativeUnit", id: "au", name: "Finance" } }), mayBeOlder: true },
      { actor: "admin@contoso.com", at: NOW, namesRight: true, namesVia: false },
    );
    expect(line).toMatchObject({
      holder: "Holder x",
      holderType: "User",
      holderDetail: "x@contoso.com",
      right: "Global Administrator",
      tier: "T0",
      path: "Direct, PIM eligible",
      assignment: "Eligible",
      scope: "Admin unit: Finance",
      mayBeOlder: true,
    });
  });

  it("says who a delegated grant acts for", () => {
    const line = alertLine(
      { row: row("x", { rightType: "delegated", relation: "adminConsent", scope: undefined, onBehalfOf: { kind: "allUsers" } }), mayBeOlder: false },
      null,
    );
    expect(line.scope).toBe("For All users");
    expect(line.actor).toBeNull();
  });

  it("writes Unclassified as plain text, never as none or T2", () => {
    const text = (tier: PermissionCheckRow["tier"]) => alertLine({ row: row("x", { tier }), mayBeOlder: false }, null).tier;
    expect(text(null)).toBe("Unclassified");
  });
});

describe("inheritViaActors", () => {
  const granted: GrantActor = { actor: "admin@contoso.com", at: NOW, namesRight: true, namesVia: false };
  const line = (r: PermissionCheckRow, actor: GrantActor | null = null) => alertLine({ row: r, mayBeOlder: false }, actor);
  // Every group is named "Admins": matching must go by id.
  const group = (id: string, extra: Partial<PermissionCheckRow> = {}, actor: GrantActor | null = granted) =>
    line(row("g", { holder: { ...holder(id, "group"), displayName: "Admins" }, ...extra }), actor);
  /** A member of group-1, with its own audit match `own`, among `others`. */
  const member = (others: WatchAlertLine[], own: GrantActor | null = null, extra: Partial<PermissionCheckRow> = {}) => {
    const [after] = inheritViaActors([line(row("u", { relation: "member", via: admins, ...extra }), own), ...others]);
    return [after.actor, after.actorThrough];
  };

  it("gives a group member the actor of the group's role grant", () => {
    expect(member([group("group-1")])).toEqual([granted, "Admins"]);
  });

  it("gives a member of an eligible group the actor of the group's eligible grant", () => {
    expect(member([group("group-1", { eligible: true })], null, { viaEligible: true })).toEqual([granted, "Admins"]);
  });

  it("gives an owner the actor of the grant to the service principal — by client id for an application path", () => {
    const api = { rightType: "application" as const, right: "Mail.Read", scope: undefined, tier: null };
    const sp = line(row("s", { ...api, holder: holder("sp-1", "servicePrincipal", "client-1") }), granted);
    const appOwner = line(row("u", { ...api, relation: "owner", via: { id: "client-1", displayName: "Payroll", kind: "application" } }));
    const spOwner = line(row("v", { ...api, relation: "owner", via: { id: "sp-1", displayName: "Payroll", kind: "servicePrincipal" } }));
    const [, app, servicePrincipal] = inheritViaActors([sp, appOwner, spOwner]);
    expect(app).toMatchObject({ actor: granted, actorThrough: "Payroll" });
    expect(servicePrincipal).toMatchObject({ actor: granted, actorThrough: "Payroll" });
  });

  it("takes the first matching grant in read order — admin consent before a user's consent", () => {
    const delegated = { rightType: "delegated" as const, right: "Mail.Read", scope: undefined, tier: null };
    const sp = holder("sp-1", "servicePrincipal", "client-1");
    const userConsent = { actor: "user@contoso.com", at: EARLIER, namesRight: true, namesVia: false };
    const admin = line(row("s", { ...delegated, holder: sp, relation: "adminConsent", onBehalfOf: { kind: "allUsers" } }), granted);
    const user = line(row("s", { ...delegated, holder: sp, relation: "userConsent", onBehalfOf: { kind: "user", id: "u-1" } }), userConsent);
    const owner = line(row("o", { ...delegated, relation: "owner", via: { id: "client-1", displayName: "Payroll", kind: "application" } }));
    expect(inheritViaActors([admin, user, owner])[2].actor).toEqual(granted);
  });

  it("keeps a line's own match when it names the path object", () => {
    const own = { actor: "owner@contoso.com", at: EARLIER, namesRight: false, namesVia: true };
    expect(member([group("group-1")], own)).toEqual([own, ""]);
  });

  it("replaces a line's own match that does not name the path object", () => {
    const own = { actor: "owner@contoso.com", at: EARLIER, namesRight: true, namesVia: false };
    expect(member([group("group-1")], own)).toEqual([granted, "Admins"]);
  });

  it.each([
    ["the path object's grant is not in the run", []],
    ["the path object got another right", [group("group-1", { right: "Privileged Role Administrator" })]],
    ["the path object got the right at another scope", [group("group-1", { scope: { level: "administrativeUnit", id: "au" } })]],
    ["the path object got the right as another type", [group("group-1", { rightType: "appRole" })]],
    ["the path object's grant is eligible and the path is not", [group("group-1", { eligible: true })]],
    ["the path object holds it only through a path itself", [group("group-1", { relation: "member", via: { id: "group-9", displayName: "Outer", kind: "group" } })]],
    ["the path object's grant has no actor", [group("group-1", {}, null)]],
    ["the path object's grant event does not name the right", [group("group-1", {}, { ...granted, namesRight: false })]],
    ["the path object's grant may be older", [{ ...group("group-1"), mayBeOlder: true }]],
    ["another object of the same name got it", [group("group-2")]],
  ])("inherits nothing when %s", (_label, others) => {
    expect(member(others)).toEqual([null, ""]);
  });
});

describe("watchHolderCards", () => {
  const line = (r: PermissionCheckRow) => alertLine({ row: r, mayBeOlder: false }, null);
  const api = { rightType: "application" as const, relation: "direct" as const, right: "Mail.Read", scope: undefined, tier: null };
  const ENTRA = "https://entra.microsoft.com/#view";

  it("groups the new grants per holder id in the order of the read — not per display name", () => {
    const twin = { ...row("a").holder, id: "holder-twin" };
    const lines = [row("a"), row("b"), row("a", { right: "Privileged Role Administrator" }), row("t", { holder: twin })].map(line);
    const cards = watchHolderCards(lines);
    expect(cards.map((c) => [c.grants[0].row.holder.id, c.holder, c.grants.map((g) => g.right)])).toEqual([
      ["holder-a", "Holder a", ["Global Administrator", "Privileged Role Administrator"]],
      ["holder-b", "Holder b", ["Global Administrator"]],
      ["holder-twin", "Holder a", ["Global Administrator"]],
    ]);
  });

  it.each([
    [
      "a user with a directly held role → Assigned roles",
      [row("u")],
      `${ENTRA}/Microsoft_AAD_UsersAndTenants/UserProfileMenuBlade/~/AdministrativeRole/userId/holder-u`,
    ],
    ["a user holding the role only through a group → overview", [row("u", { relation: "member", via: admins })], getEntraUserUrl("holder-u")],
    ["a user with an app role → overview", [row("u", { ...api, rightType: "appRole" })], getEntraUserUrl("holder-u")],
    [
      "a service principal with an API permission → Permissions",
      [row("s", { ...api, holder: holder("sp-1", "servicePrincipal", "app-1") })],
      `${ENTRA}/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Permissions/objectId/sp-1/appId/app-1`,
    ],
    [
      "a service principal holding only a role → overview",
      [row("s", { holder: holder("sp-1", "servicePrincipal", "app-1") })],
      getEntraServicePrincipalUrl("sp-1", "app-1"),
    ],
    [
      "a managed identity with an API permission → Permissions",
      [row("m", { ...api, holder: holder("mi-1", "managedIdentity", "app-2") })],
      `${ENTRA}/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Permissions/objectId/mi-1/appId/app-2`,
    ],
    ["a service principal without a client id → no link", [row("s", { ...api, holder: holder("sp-2", "servicePrincipal") })], ""],
    ["a group → its page", [row("g", { holder: holder("grp-1", "group") })], getEntraGroupUrl("grp-1")],
    ["an unknown holder → no link", [row("x", { holder: holder("gone-1", "unknown") })], ""],
  ])("links %s", (_label, rows, url) => {
    expect(watchHolderCards(rows.map(line))[0].entraUrl).toBe(url);
  });

  it("links the object a member or owner path runs through, when Entra can open it from the path", () => {
    const viaGroup = line(row("u", { relation: "member", via: admins }));
    const viaApp = line(row("u", { ...api, relation: "owner", via: { id: "client-1", displayName: "Payroll", kind: "application" } }));
    const viaSp = line(row("u", { ...api, relation: "owner", via: { id: "sp-9", displayName: "Payroll", kind: "servicePrincipal" } }));
    expect(viaGroup.viaUrl).toBe(getEntraGroupUrl("group-1"));
    expect(viaApp.viaUrl).toBe(getEntraAppRegistrationUrl("client-1"));
    expect(viaSp.viaUrl).toBe("");
    expect(line(row("u")).viaUrl).toBe("");
  });
});

describe("watchMailSubject", () => {
  const line = (holder: string, extra: Partial<PermissionCheckRow> = {}): WatchAlertLine =>
    alertLine({ row: row(holder, extra), mayBeOlder: false }, null);
  const alert = (alerts: WatchAlertLine[]) => ({ mail: "alert" as const, alerts });

  it.each([
    ["one holder, one right", [line("a")], "[T0] New holder of Global Administrator – Watch"],
    [
      "one holder, one right reached by two paths",
      [line("a"), line("a", { relation: "member", via: admins })],
      "[T0] New holder of Global Administrator – Watch",
    ],
    [
      "one holder, several rights",
      [line("a"), line("a", { right: "Privileged Role Administrator" })],
      "[T0] New holder of 2 watched permissions – Watch",
    ],
    ["several holders", [line("a"), line("b"), line("c")], "[T0] 3 new holders of watched permissions – Watch"],
    ["the highest tier among the grants", [line("a", { tier: "t2" }), line("b", { tier: "t1" })], "[T1] 2 new holders of watched permissions – Watch"],
    ["T0 over an earlier T1", [line("a", { tier: "t1" }), line("b", { tier: "t0" })], "[T0] 2 new holders of watched permissions – Watch"],
    ["no classified grant: no prefix", [line("a", { tier: null })], "New holder of Global Administrator – Watch"],
  ])("words %s", (_label, alerts, subject) => {
    expect(watchMailSubject(alert(alerts), "Watch")).toBe(subject);
  });

  it.each([
    ["inventory", "[Permission Watch] Watch active – Watch"],
    ["failing", "[Permission Watch] Watch not working – Watch"],
    ["recovered", "[Permission Watch] Watch working again – Watch"],
    [null, ""],
  ] as const)("words %j", (mail, subject) => {
    expect(watchMailSubject({ mail, alerts: [] }, "Watch")).toBe(subject);
  });
});
