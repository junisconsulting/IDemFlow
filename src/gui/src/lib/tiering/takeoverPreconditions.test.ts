/**
 * Takeover preconditions (ADR 0012, ADR 0014): which group and which application owner turns
 * a T1 role into a path to Global Administrator, what the section counts, and that anything
 * unread shows as unknown and never as "no gap". Tiers and role names come from the real tier
 * data; there is no fake fixture.
 */
import { describe, expect, it } from "vitest";
import type { AzureRoleRow, DirectoryPrincipal, ProtectionGroup, Read } from "@/lib/tiering/t0Protection";
import { openedBy } from "@/lib/tiering/roleTiering";
import {
  PRECONDITION_FIX,
  azureCountedReach,
  buildTakeoverPreconditions,
  preconditionKpi,
  reachesSeveralSubscriptions,
  type AzurePreconditionFacts,
  type AzureReachGrant,
  type ListedApp,
} from "@/lib/tiering/takeoverPreconditions";

/** Owner, Azure Level 0. */
const OWNER = "8e3af657-a8ff-443c-a75c-2fe8c4bcb635";
/** Contributor, Azure Level 1, can take over an identity. */
const CONTRIBUTOR = "b24988ac-6180-42a0-ab88-20f7382dd24c";
/** Reader, Azure Level 2. */
const READER = "acdd72a7-3385-48ef-bd42-f606fba81ae7";

const MG = "/providers/Microsoft.Management/managementGroups/platform";
const SUB_A = "/subscriptions/AAAA";
const SUB_B = "/subscriptions/bbbb";

const ok = <T>(value: T): Read<T> => ({ ok: true, value });
const row = (principalId: string, roleDefGuid: string, scope: string): AzureRoleRow => ({ principalId, roleDefGuid, scope });
const user = (id: string): DirectoryPrincipal => ({ "@odata.type": "#microsoft.graph.user", id, displayName: id, userPrincipalName: `${id}@x` });
const plainGroup = (id: string, extra: Partial<ProtectionGroup> = {}): ProtectionGroup => ({ id, displayName: id, isAssignableToRole: null, ...extra });
const atSubscriptions = (...ids: string[]): AzureReachGrant[] =>
  ids.map((scopeId) => ({ roleDefinitionId: CONTRIBUTOR, level: "subscription", scopeId, scopeName: scopeId.toUpperCase() }));
const atManagementGroup: AzureReachGrant[] = [{ roleDefinitionId: OWNER, level: "managementGroup", scopeId: "platform", scopeName: "Platform" }];
const azure = (facts: Partial<AzurePreconditionFacts>): Read<AzurePreconditionFacts> => ok({ reaching: [], others: [], ...facts });

/** Azure read and empty, no applications; tests override what they need. */
function build(over: {
  azure?: Read<AzurePreconditionFacts> | undefined;
  apps?: ListedApp[];
  appOwners?: Read<ReadonlyMap<string, DirectoryPrincipal[] | string>>;
  verdict?: (userId: string) => boolean | string;
  appsUnread?: string[];
} = {}) {
  return buildTakeoverPreconditions({
    azure: "azure" in over ? over.azure : azure({}),
    apps: over.apps ?? [],
    appOwners: over.appOwners ?? ok(new Map()),
    protectedByRoleAssignment: over.verdict ?? (() => false),
    appsUnread: over.appsUnread,
  });
}

describe("which group reaches more than one subscription (ADR 0014)", () => {
  const reach = (rows: AzureRoleRow[]) => azureCountedReach(rows).get("g");

  it("counts an assignment at a management group, whatever hangs below it", () => {
    expect(reachesSeveralSubscriptions(reach([row("g", OWNER, MG)])!)).toBe(true);
  });

  it("counts assignments at two subscriptions, and not two at the same one", () => {
    expect(reachesSeveralSubscriptions(reach([row("g", OWNER, SUB_A), row("g", CONTRIBUTOR, SUB_B)])!)).toBe(true);
    // Scope casing varies in Azure: the same subscription twice is still one.
    expect(reachesSeveralSubscriptions(reach([row("g", OWNER, SUB_A), row("g", CONTRIBUTOR, "/subscriptions/aaaa")])!)).toBe(false);
  });

  it("does not count a single subscription, nor rights below two subscriptions", () => {
    expect(reachesSeveralSubscriptions(reach([row("g", OWNER, SUB_A)])!)).toBe(false);
    // The query collapses everything below a subscription into ".../below"; a resource group reads the same.
    const below = reach([row("g", CONTRIBUTOR, `${SUB_A}/below`), row("g", CONTRIBUTOR, `${SUB_B}/resourceGroups/rg2`)])!;
    // The group is known to hold a counted Azure right, only below the subscription.
    expect(below).toEqual({ managementGroups: [], subscriptions: [] });
    expect(reachesSeveralSubscriptions(below)).toBe(false);
  });

  it("ignores a role that neither controls access nor takes over an identity, and a scope outside management groups and subscriptions", () => {
    expect(azureCountedReach([row("g", READER, MG), row("g", READER, SUB_A), row("g", READER, SUB_B)]).has("g")).toBe(false);
    expect(azureCountedReach([row("g", OWNER, "/providers/Microsoft.Billing/billingAccounts/x")]).has("g")).toBe(false);
  });
});

describe("group findings", () => {
  it("lists a group that is not role-assignable, with its rights, the roles and permissions it opens, and the advice", () => {
    const { findings } = build({ azure: azure({ reaching: [{ group: plainGroup("platform-team"), grants: atSubscriptions("a", "b") }] }) });
    expect(findings).toEqual([
      {
        kind: "group",
        id: "platform-team",
        displayName: "platform-team",
        gap: ["Not role-assignable", "Azure: Contributor at 2 subscriptions (A, B)"],
        ...openedBy("azureGroup"),
        advice: [PRECONDITION_FIX.group],
        state: "finding",
      },
    ]);
    expect(findings[0].roles).toContain("Groups Administrator");
    expect(findings[0].permissions).toContain("GroupMember.ReadWrite.All");
    expect(PRECONDITION_FIX.group).toContain("500 role-assignable groups");
  });

  it("names a management group, and shortens a long list of subscriptions", () => {
    const { findings } = build({
      azure: azure({ reaching: [{ group: plainGroup("g"), grants: [...atManagementGroup, ...atSubscriptions("a", "b", "c", "d", "e")] }] }),
    });
    expect(findings[0].gap).toEqual([
      "Not role-assignable",
      "Azure: Owner at management group Platform",
      "Azure: Contributor at 5 subscriptions (A, B, C and 2 more)",
    ]);
  });

  it("does not list a role-assignable group", () => {
    const group = plainGroup("g", { isAssignableToRole: true });
    expect(build({ azure: azure({ reaching: [{ group, grants: atManagementGroup }] }) }).findings).toEqual([]);
  });

  it("says of a dynamic group that it can never become role-assignable", () => {
    const group = plainGroup("g", { groupTypes: ["DynamicMembership"] });
    const { findings } = build({ azure: azure({ reaching: [{ group, grants: atManagementGroup }] }) });
    expect(findings[0].advice).toEqual([PRECONDITION_FIX.dynamicGroup]);
    expect(PRECONDITION_FIX.dynamicGroup).toContain("never become role-assignable");
  });
});

describe("the groups beside the findings: counted, not listed", () => {
  it("counts the groups at one subscription or below that are not role-assignable", () => {
    const others = [plainGroup("a"), plainGroup("b", { isAssignableToRole: true }), plainGroup("c")];
    const result = build({ azure: azure({ others }) });
    expect(result.otherGroups).toBe(2);
    expect(result.findings).toEqual([]);
  });

  it("leaves a group synced from on-premises out of the findings and of that count, and counts it apart", () => {
    const synced = { onPremisesSyncEnabled: true };
    const result = build({
      azure: azure({
        reaching: [
          { group: plainGroup("ad-platform", synced), grants: atManagementGroup },
          { group: plainGroup("cloud-platform"), grants: atManagementGroup },
        ],
        others: [plainGroup("ad-team", synced), plainGroup("cloud-team")],
      }),
    });
    expect(result.findings.map((f) => f.id)).toEqual(["cloud-platform"]);
    expect(result.otherGroups).toBe(1);
    expect(result.syncedGroups).toBe(2);
  });

  it("is zero without such groups, and undefined while Azure is read or where it could not be", () => {
    expect(build()).toMatchObject({ otherGroups: 0, syncedGroups: 0 });
    const reading = build({ azure: undefined });
    expect(reading.otherGroups).toBeUndefined();
    expect(reading.syncedGroups).toBeUndefined();
    expect(reading.notes).toEqual([{ label: "Groups with Azure rights that control access or take over an identity", reason: "Reading Azure Resource Graph…", pending: true }]);
    const refused = build({ azure: { ok: false, reason: "No read access" } });
    expect(refused.otherGroups).toBeUndefined();
    expect(refused.findings).toEqual([]);
    expect(refused.notes).toEqual([{ label: "Groups with Azure rights that control access or take over an identity", reason: "No read access" }]);
  });
});

describe("owners of applications with T0 rights", () => {
  const app: ListedApp = {
    id: "sp",
    displayName: "HR Sync",
    because: ["T0 Graph permission RoleManagement.ReadWrite.Directory"],
    application: { id: "app", displayName: "HR Sync" },
  };
  const owners = (sp: DirectoryPrincipal[] | string, registration: DirectoryPrincipal[] | string = []) =>
    ok(new Map<string, DirectoryPrincipal[] | string>([["sp", sp], ["app", registration]]));

  it("lists one row per application with its unprotected owners at both objects, and names the roles and permissions it opens", () => {
    const { findings } = build({ apps: [app], appOwners: owners([user("max")], [user("eva")]) });
    expect(findings).toEqual([
      {
        kind: "application",
        id: "sp",
        displayName: "HR Sync",
        gap: [
          "T0 Graph permission RoleManagement.ReadWrite.Directory",
          "Owner of the enterprise application: max (max@x), an account no role-assignable group and no permanently active role protects",
          "Owner of the app registration: eva (eva@x), an account no role-assignable group and no permanently active role protects",
        ],
        ...openedBy("ownedApp"),
        advice: [PRECONDITION_FIX.owner],
        state: "finding",
      },
    ]);
  });

  it("lists no application whose owners are all protected, or that only a service principal owns", () => {
    const sp: DirectoryPrincipal = { "@odata.type": "#microsoft.graph.servicePrincipal", id: "other", displayName: "other" };
    expect(build({ apps: [app], appOwners: owners([user("admin"), sp]), verdict: () => true }).findings).toEqual([]);
    expect(build({ apps: [app], appOwners: owners([sp]) }).findings).toEqual([]);
    expect(build({ apps: [app], appOwners: owners([]) }).findings).toEqual([]);
  });

  it("shows an owner whose protection is unknown, and owners that could not be read, as unknown", () => {
    const unknownOwner = build({ apps: [app], appOwners: owners([user("max")]), verdict: () => "Which groups it is a member of could not be read: 503" });
    expect(unknownOwner.findings[0]).toMatchObject({ state: "unknown", advice: [] });
    expect(unknownOwner.findings[0].gap).toContain(
      "Owner of the enterprise application: max (max@x). Which groups it is a member of could not be read: 503",
    );

    const unread = build({ apps: [app], appOwners: owners("500") });
    expect(unread.findings[0]).toMatchObject({ state: "unknown" });
    expect(unread.findings[0].gap).toContain("The owners of the enterprise application could not be read: 500");
  });

  it("is unknown when the app registration itself could not be read: nobody read its owners", () => {
    const unreadable: ListedApp = { ...app, application: { unreadable: "429" } };
    const { findings } = build({ apps: [unreadable], appOwners: ok(new Map([["sp", []]])), verdict: () => true });
    expect(findings[0]).toMatchObject({ state: "unknown", advice: [] });
    expect(findings[0].gap).toContain("The app registration could not be read, so its owners are unknown: 429");
    // An application registered in another tenant has no registration here: nothing to read, no row.
    expect(build({ apps: [{ ...app, application: null }], appOwners: ok(new Map([["sp", []]])) }).findings).toEqual([]);
  });

  it("keeps the finding when one owner is unprotected and another could not be judged", () => {
    const verdict = (id: string) => (id === "max" ? false : "unknown reason");
    expect(build({ apps: [app], appOwners: owners([user("max"), user("eva")]), verdict }).findings[0].state).toBe("finding");
  });

  it("becomes a note when the owners read failed as a whole, and reads nothing without applications", () => {
    const failed = build({ apps: [app], appOwners: { ok: false, reason: "403" } });
    expect(failed.findings).toEqual([]);
    expect(failed.notes).toEqual([{ label: "Owners of applications with T0 rights", reason: "403" }]);
    expect(build({ appOwners: { ok: false, reason: "403" } }).notes).toEqual([]);
  });

  it("says so when a read that decides which applications are listed failed: an empty list is then no 'no gap'", () => {
    const result = build({ appsUnread: ["403"] });
    expect(result.notes).toEqual([{ label: "Applications with T0 rights", reason: "403" }]);
    expect(preconditionKpi(result)).toEqual({ count: 0, unknown: 0, complete: false });
  });
});

describe("the section's order and its count", () => {
  it("puts findings before rows that could not be judged, each by name, and counts them apart", () => {
    const app: ListedApp = { id: "sp", displayName: "a-app", because: [], application: null };
    const result = build({
      azure: azure({
        reaching: [
          { group: plainGroup("b-team"), grants: atManagementGroup },
          { group: plainGroup("a-team"), grants: atManagementGroup },
        ],
      }),
      apps: [app],
      appOwners: ok(new Map([["sp", "500"]])),
    });
    expect(result.findings.map((f) => f.id)).toEqual(["a-team", "b-team", "sp"]);
    expect(preconditionKpi(result)).toEqual({ count: 2, unknown: 1, complete: true });
  });

  it("is incomplete while a source is unread", () => {
    expect(preconditionKpi(build({ azure: undefined })).complete).toBe(false);
  });
});
