import { describe, expect, it } from "vitest";
import { buildT0WatchResult, t0WatchSelection, watchCustomRoles, withCustomRoleRights, type T0WatchHolders } from "@/lib/access/t0RightsWatch";
import type { CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import type { WatchAlertLine, WatchState } from "@/lib/access/permissionWatch";
import { APPLICATION_PERMISSIONS, ENTRA_ROLES } from "@/lib/tiering/roleTiering";
import type { T0WatchResult } from "@/types/automation";
import type { PermissionCheckRequest, PermissionCheckRow } from "@/types/permissionCheck";

const GRAPH = { id: "graph-sp-object-id", appId: "00000003-0000-0000-c000-000000000000", displayName: "Microsoft Graph" };
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const GLOBAL_READER = "f2ef992c-3afb-46b9-b7cf-a126ee74c451";
const ROLE_MANAGEMENT_RW = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
const USER_READ_ALL = "df021288-bdef-4463-88db-98f22de89214";

const NOW = "2026-12-01T12:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * DAY).toISOString();

/** A direct Global Administrator row with a real Permission Check key shape. */
const row = (holder: string, extra: Partial<PermissionCheckRow> = {}): PermissionCheckRow => {
  const r: Omit<PermissionCheckRow, "key"> = {
    holder: { id: `holder-${holder}`, displayName: `Holder ${holder}`, kind: "user", isMicrosoft: false, isDisabled: false },
    right: "Global Administrator",
    rightType: "role",
    relation: "direct",
    eligible: false,
    viaEligible: false,
    scope: { level: "tenant", id: "/" },
    tier: "t0",
    ...extra,
  };
  const via = r.via ? `${r.via.kind}:${r.via.id}` : "";
  const key = [r.holder.id, r.rightType, r.right, r.relation, via, r.eligible ? "e" : "", r.viaEligible ? "ve" : "", "", r.scope?.id ?? ""].join("|");
  return { key, ...r };
};

/** A run as runWatch returns it, with only what the record reads. */
const run = (rows: PermissionCheckRow[], extra: { alerts?: WatchAlertLine[]; unreadable?: string[]; pimStatus?: "ok" | "unlicensed" | "unreadable"; gaps?: string[] } = {}) => ({
  rows,
  alerts: extra.alerts ?? [],
  unreadable: extra.unreadable ?? [],
  pimStatus: extra.pimStatus ?? "ok",
  nextState: { gaps: extra.gaps ?? [] } as WatchState,
});

/** A previous run's holder list: its keys, the rights it watched and its gaps. */
const st = (holders: string[], rights: string[] = [], gaps: string[] = []): T0WatchHolders => ({ holders, rights, gaps });

const entry = (r: PermissionCheckRow, foundAt: string) => ({
  key: r.key,
  holder: r.holder.displayName,
  holderType: "User",
  right: r.right,
  path: "Direct",
  grantedBy: null,
  foundAt,
});

describe("t0WatchSelection", () => {
  const selection = t0WatchSelection(GRAPH);
  const roles = selection.flatMap((e) => (e.category === "entraRoles" ? e.roles : []));
  const api = selection.find((e): e is Extract<PermissionCheckRequest, { category: "apiPermissions" }> => e.category === "apiPermissions");

  it("watches every T0 Entra role by template id, built in, and nothing else", () => {
    expect(roles).toHaveLength(ENTRA_ROLES.filter((r) => r.tier === "t0").length);
    expect(roles).toContainEqual({ id: GLOBAL_ADMIN, displayName: "Global Administrator", isBuiltIn: true });
    expect(roles.map((r) => r.id)).not.toContain(GLOBAL_READER);
  });

  it("watches every T0 Graph application permission on Graph's service principal, without delegated grants", () => {
    expect(api?.resource).toEqual(GRAPH);
    expect(api?.permissions).toHaveLength(APPLICATION_PERMISSIONS.filter((p) => p.tier === "t0").length);
    expect(api?.permissions).toContainEqual({ name: "RoleManagement.ReadWrite.Directory", appRoleIds: [ROLE_MANAGEMENT_RW], hasDelegated: false });
    expect(api?.permissions.every((p) => !p.hasDelegated)).toBe(true);
    expect(api?.permissions.flatMap((p) => p.appRoleIds)).not.toContain(USER_READ_ALL);
  });
});

describe("custom roles judged T0 in the tenant (ADR 0025)", () => {
  const verdict = (roleId: string, tier: CustomRoleVerdict["tier"]): CustomRoleVerdict => ({ roleId, displayName: `Role ${roleId}`, tier, reason: `reason ${roleId}.` });
  const read = (...verdicts: CustomRoleVerdict[]) => ({ ok: true as const, value: verdicts });
  const kept = (...ids: string[]) => ids.map((id) => ({ id, displayName: `Role ${id}` }));

  it("adds them to the selection as T0 rights that are not built in", () => {
    const roles = t0WatchSelection(GRAPH, kept("c")).flatMap((e) => (e.category === "entraRoles" ? e.roles : []));
    expect(roles).toContainEqual({ id: "c", displayName: "Role c", isBuiltIn: false, judgedTier: "t0" });
    expect(roles).toHaveLength(ENTRA_ROLES.filter((r) => r.tier === "t0").length + 1);
  });

  it("watches the T0 ones, leaves the Unclassified ones, and only records them on the first run that judges custom roles", () => {
    const first = watchCustomRoles(read(verdict("t0", "t0"), verdict("plain", null)), undefined);
    expect(first.roles).toEqual([{ id: "t0", displayName: "Role t0", whyT0: "Custom role. reason t0." }]);
    expect(first.snapshot).toEqual(kept("t0"));
    expect(first.unreadable).toEqual([]);
    // No snapshot of custom roles yet: the rights stay as they were, so the role counts as newly watched.
    expect(withCustomRoleRights(["role:Global Administrator"], undefined, first.roles)).toEqual(["role:Global Administrator"]);
  });

  it("says 'T0 since this check' for a role the previous snapshot did not hold, and compares against rights that include it", () => {
    const now = watchCustomRoles(read(verdict("old", "t0"), verdict("turned", "t0")), kept("old"));
    expect(now.roles.map((r) => r.whyT0)).toEqual(["Custom role. reason old.", "Custom role, T0 since this check. reason turned."]);
    // Sorted like watchRightIds, so an unchanged watch is no changed configuration.
    expect(withCustomRoleRights(["role:Global Administrator", "role:Role old"], kept("old"), now.roles)).toEqual([
      "role:Global Administrator",
      "role:Role old",
      "role:Role turned",
    ]);
  });

  it("watches a role on that was T0 while its policy cannot be read, names every Unknown role, and drops one that is Unclassified now", () => {
    const now = watchCustomRoles(read(verdict("blind", undefined), verdict("never", undefined), verdict("demoted", null)), kept("blind", "demoted"));
    expect(now.roles).toEqual([{ id: "blind", displayName: "Role blind", whyT0: "Custom role, T0 at the last check. reason blind." }]);
    expect(now.snapshot).toEqual(kept("blind"));
    expect(now.unreadable).toEqual(["the consent policy of the custom role Role blind", "the consent policy of the custom role Role never"]);
  });

  it("keeps the previous roles and snapshot when the custom roles themselves cannot be read", () => {
    const now = watchCustomRoles({ ok: false, reason: "Throttled" }, kept("a"));
    expect(now.roles.map((r) => r.id)).toEqual(["a"]);
    expect(now.snapshot).toEqual(kept("a"));
    expect(now.unreadable).toEqual(["the custom roles of the tenant"]);
    // Before any snapshot there is nothing to keep, and none is taken: the next readable run is the first.
    expect(watchCustomRoles({ ok: false, reason: "Throttled" }, undefined)).toMatchObject({ roles: [], snapshot: undefined });
  });

  it("carries over a role either snapshot held as T0, once per id in any case, but says 'T0 since this check' by this mode's snapshot", () => {
    expect(watchCustomRoles({ ok: false, reason: "Throttled" }, kept("a"), kept("A", "b")).snapshot?.map((r) => r.id)).toEqual(["A", "b"]);
    const now = watchCustomRoles(read(verdict("b", undefined), verdict("c", "t0")), [], kept("B", "c"));
    expect(now.roles.map((r) => r.whyT0)).toEqual(["Custom role, T0 at the last check. reason b.", "Custom role, T0 since this check. reason c."]);
  });
});

describe("buildT0WatchResult", () => {
  const a = row("a");
  const b = row("b");

  it("records no entry on the first run and keeps every holder", () => {
    const { result, holders } = buildT0WatchResult(run([a, b]), { state: null, result: null }, [], NOW);
    expect(result).toEqual({ checkedAt: NOW, entries: [], unreadable: [] });
    expect(holders).toEqual({ holders: [a.key, b.key], rights: [], gaps: [] });
  });

  it("records a holder missing from the previous list, with who granted it from the run's alerts", () => {
    const alert = { row: b, actor: { actor: "admin@contoso.test", at: NOW, namesRight: true, namesVia: false } } as WatchAlertLine;
    const { result } = buildT0WatchResult(run([a, b], { alerts: [alert] }), { state: st([a.key]), result: null }, [], NOW);
    expect(result.entries).toEqual([{ ...entry(b, NOW), grantedBy: "admin@contoso.test" }]);
  });

  it("leaves grantedBy null when no alert names the holder", () => {
    const { result } = buildT0WatchResult(run([a, b]), { state: st([a.key]), result: null }, [], NOW);
    expect(result.entries[0].grantedBy).toBeNull();
  });

  it("names the holder's kind and path as the watch mail does", () => {
    const group = { id: "g1", displayName: "grp-admins", kind: "group" as const };
    const member = row("sp", {
      holder: { id: "sp1", displayName: "Deploy", kind: "servicePrincipal", isMicrosoft: false, isDisabled: false },
      relation: "member",
      via: group,
    });
    const { result } = buildT0WatchResult(run([member]), { state: st([]), result: null }, [], NOW);
    expect(result.entries[0]).toMatchObject({ holder: "Deploy", holderType: "Application", path: "Member of group grp-admins" });
  });

  it("does not count the holders of a newly watched right as new", () => {
    const app = row("app", { right: "RoleManagement.ReadWrite.Directory", rightType: "application", scope: undefined });
    const right = "api:RoleManagement.ReadWrite.Directory";
    // The previous run did not watch the right: its holders were only newly watched.
    const { result, holders } = buildT0WatchResult(run([a, app]), { state: st([a.key]), result: null }, [right], NOW);
    expect(result.entries).toEqual([]);
    expect(holders.holders).toContain(app.key);
    expect(holders.rights).toEqual([right]);
    // Watched before, the same holder is new: judged by the record, not the mail-gated snapshot.
    const watched = buildT0WatchResult(run([a, app]), { state: st([a.key], [right]), result: null }, [right], NOW);
    expect(watched.result.entries.map((e) => e.key)).toEqual([app.key]);
  });

  it("renews the time of a holder that came back, keeping one entry, newest first", () => {
    const previous: T0WatchResult = { checkedAt: daysAgo(1), entries: [entry(b, daysAgo(3)), entry(a, daysAgo(2))], unreadable: [] };
    // b disappeared at some run and is back now.
    const { result } = buildT0WatchResult(run([a, b]), { state: st([a.key]), result: previous }, [], NOW);
    expect(result.entries.map((e) => [e.key, e.foundAt])).toEqual([
      [b.key, NOW],
      [a.key, daysAgo(2)],
    ]);
  });

  it("drops entries older than 7 days", () => {
    const previous: T0WatchResult = { checkedAt: daysAgo(1), entries: [entry(a, daysAgo(6)), entry(b, daysAgo(8))], unreadable: [] };
    const { result } = buildT0WatchResult(run([a, b]), { state: st([a.key, b.key]), result: previous }, [], NOW);
    expect(result.entries.map((e) => e.key)).toEqual([a.key]);
  });

  it("keeps a previous holder an unreadable path may hide, so its return is not new", () => {
    const group = { id: "g1", displayName: "grp-admins", kind: "group" as const };
    const member = row("m", { relation: "member", via: group });
    const gone = buildT0WatchResult(run([a], { gaps: ["g1"], unreadable: ["grp-admins"] }), { state: st([a.key, member.key]), result: null }, [], NOW);
    expect(gone.holders.holders).toEqual([a.key, member.key]);
    expect(gone.holders.gaps).toEqual(["g1"]);
    expect(gone.result.unreadable).toEqual(["grp-admins"]);
    // Without a gap that could hide it, a missing holder is gone.
    expect(buildT0WatchResult(run([a]), { state: st([a.key, member.key]), result: null }, [], NOW).holders.holders).toEqual([a.key]);
  });

  it("marks a new holder whose path the previous run could not read as possibly older", () => {
    const group = { id: "g1", displayName: "grp-admins", kind: "group" as const };
    const member = row("m", { relation: "member", via: group });
    const { result } = buildT0WatchResult(run([a, member]), { state: st([a.key], [], ["g1"]), result: null }, [], NOW);
    expect(result.entries).toEqual([{ ...entry(member, NOW), path: "Member of group grp-admins", mayBeOlder: true }]);
    // Read before, the same new holder carries no mark.
    expect(buildT0WatchResult(run([a, member]), { state: st([a.key]), result: null }, [], NOW).result.entries[0]).not.toHaveProperty("mayBeOlder");
  });

  it("names unreadable PIM as a gap, but not PIM missing for lack of a licence", () => {
    expect(buildT0WatchResult(run([a], { pimStatus: "unreadable", gaps: ["pim"] }), { state: null, result: null }, [], NOW).result.unreadable).toEqual(["PIM"]);
    expect(buildT0WatchResult(run([a], { pimStatus: "unlicensed" }), { state: null, result: null }, [], NOW).result.unreadable).toEqual([]);
  });
});
