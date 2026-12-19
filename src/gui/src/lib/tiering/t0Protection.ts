/**
 * T0 Protection — the rules (spec decisions 25–35, 52, 62, 63, 86, 87, 91, 92, 96; ADR 0008).
 *
 * Inputs are the facts `t0ProtectionReads.ts` read from the tenant; the output is one row per
 * T0-relevant object with its two protection columns, why it is listed, and one sentence per
 * finding. The page is read-only: nothing here, or in the reads, changes the tenant.
 *
 * Unknown is never unprotected (decision 33). A read that failed makes the affected cells
 * "unknown" with the reason; a read that decides which objects are listed at all becomes a
 * source note instead. Either way the other sources' rows stay intact.
 *
 * Pure: tiers come from IDemFlow's tier data (`roleTiering.ts`), like every tier lookup.
 */

import { parseGroupName } from "@/lib/naming";
import { parseAzureScope } from "@/lib/graph/armScope";
import { highestTier, TIER_LABEL_SHORT, type Tier } from "@/lib/tiers";
import {
  MICROSOFT_GRAPH_APP_ID,
  applicationPermissionEntry,
  applicationPermissionTier,
  azureRoleControlsOrTakesOver,
  azureRoleEntry,
  entraRoleEntry,
  entraRoleTier,
} from "@/lib/tiering/roleTiering";
import {
  buildTakeoverPreconditions,
  type AzurePreconditionFacts,
  type ListedApp,
  type OwnersByObject,
  type TakeoverPreconditions,
} from "@/lib/tiering/takeoverPreconditions";
import type { CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import type { CaPolicy } from "@/types/conditionalAccess";
import type { GroupNamingConvention } from "@/types/group";

// ── Facts (what the reads hand in) ──────────────────────────────────────

/**
 * One read's outcome. `unlicensed`: the tenant lacks Entra ID P2, a fact rather than a gap.
 * `signInRequired`: a silent-only read (the start page's Azure part) that needs an interactive sign-in.
 */
export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; unlicensed?: boolean; signInRequired?: boolean };

/** A group as the rules need it. */
export interface ProtectionGroup {
  id: string;
  displayName: string;
  /** Graph answers null when unset: not role-assignable. */
  isAssignableToRole?: boolean | null;
  groupTypes?: string[] | null;
  /** True: synced from on-premises. Null or false: cloud-only. Absent: not read. */
  onPremisesSyncEnabled?: boolean | null;
}

/** A group as a user's memberOf or ownedObjects read returns it. */
export type GroupRef = Pick<ProtectionGroup, "id" | "displayName" | "isAssignableToRole">;

/** A group read by id: the group, or why it could not be read. A deleted group is left out. */
export type GroupLookup = ProtectionGroup | { id: string; unreadable: string };

/** A directory object as `$expand=principal` or a members read returns it. */
export interface DirectoryPrincipal {
  "@odata.type"?: string;
  id: string;
  displayName?: string | null;
  userPrincipalName?: string | null;
  /** As on `ProtectionGroup`; a members read projects it, `$expand=principal` does not. */
  onPremisesSyncEnabled?: boolean | null;
}

/** An active role assignment (roleAssignments) or an eligibility (roleEligibilityScheduleInstances). */
export interface RoleGrant {
  principalId: string;
  roleDefinitionId: string;
  directoryScopeId?: string | null;
  /** Eligibility only: "Group" = a member's copy of a group's eligibility, which is listed itself. */
  memberType?: string | null;
  principal?: DirectoryPrincipal | null;
}

/** An active role assignment instance (roleAssignmentScheduleInstance). */
export interface ActiveInstance {
  principalId: string;
  roleDefinitionId: string;
  directoryScopeId?: string | null;
  /** "Assigned" | "Activated" */
  assignmentType?: string | null;
  endDateTime?: string | null;
  /** "Direct" | "Group" */
  memberType?: string | null;
}

/** A PIM for Groups eligibility (privilegedAccessGroupEligibilitySchedule). */
export interface GroupEligibility {
  principalId: string;
  /** "member" | "owner" */
  accessId?: string | null;
  principal?: DirectoryPrincipal | null;
}

/** A row of the Resource Graph read: a group's role assignment at a management group. */
export interface AzureRoleRow {
  principalId: string;
  roleDefGuid: string;
  scope: string;
}

/** (b): a group holding an Azure role that controls access or takes over an identity at a management group. */
export interface AzureGroupGrant {
  group: GroupLookup;
  roleDefinitionId: string;
  managementGroupId: string;
  managementGroupName?: string;
}

/** An app role assignment on Microsoft Graph's service principal (appRoleAssignedTo). */
export interface GraphPermissionGrant {
  principalId: string;
  appRoleId: string;
  principalType?: string | null;
  principalDisplayName?: string | null;
}

/** (e): a service principal holding T0 or T1 Microsoft Graph application permissions (spec hard-deletion-protection-job, decision 35). */
export interface GraphPermissionHolder {
  id: string;
  displayName: string;
  /** T0 when it holds any T0 permission, else T1. */
  tier: "t0" | "t1";
  /** Names of its Graph application permissions of that tier. */
  permissions: string[];
}

/** A service principal's app registration here; null = none in this tenant (another tenant's or Microsoft's app, a managed identity). */
export type AppRegistration = { id: string; displayName: string } | null | { unreadable: string };

/** The object kinds Hard Deletion Protection is read for, as Graph names the collections. */
export type HdpKind = "users" | "groups" | "applications" | "servicePrincipals";

/** Group id → its users (or why they could not be read). */
export type MembershipMap = ReadonlyMap<string, DirectoryPrincipal[] | string>;

/** User id → its groups (or why they could not be read). */
export type GroupsByUser = ReadonlyMap<string, GroupRef[] | string>;

/** Everything read from Microsoft Graph. */
export interface DirectoryFacts {
  caPolicies: Read<CaPolicy[]>;
  /** The groups the policies reference, by id. */
  caGroups: Read<ReadonlyMap<string, GroupLookup>>;
  /** Every group named with the convention's prefix. */
  prefixGroups: Read<ProtectionGroup[]>;
  activeRoles: Read<RoleGrant[]>;
  activeInstances: Read<ActiveInstance[]>;
  eligibleRoles: Read<RoleGrant[]>;
  /** Members and owners of every role-holding group, read on beta, service principals included (decisions 91, 96). */
  members: Read<MembershipMap>;
  owners: Read<MembershipMap>;
  /** PIM for Groups eligibilities of every role-holding group. */
  groupEligibility: Read<ReadonlyMap<string, GroupEligibility[] | string>>;
  /**
   * The groups each user the rules may list is a member of, and owns (decision 87): direct
   * role holders, and the members, owners and PIM for Groups eligibles of role-holding groups.
   */
  memberOf: Read<GroupsByUser>;
  ownedObjects: Read<GroupsByUser>;
  /** Administrative unit id → display name, for role scopes. */
  scopeNames: ReadonlyMap<string, string>;
  graphPermissions: Read<GraphPermissionHolder[]>;
  /**
   * Decisions 26 e, 91, 96: the app registration here of every listed service principal (T0 Graph
   * permissions, directory roles held directly or through a role-holding group), by its id.
   */
  servicePrincipalApps: Read<ReadonlyMap<string, AppRegistration>>;
  /** Whether Microsoft owns each of those service principals (spec hard-deletion-protection-job, decision 36); one whose read failed is absent, all when the whole read failed. */
  microsoftServicePrincipals: ReadonlyMap<string, boolean>;
  /** The owners of every listed service principal and of its app registration here, by object id. */
  appOwners: Read<OwnersByObject>;
  /** Ids with Hard Deletion Protection, per kind. */
  hdp: Record<HdpKind, Read<ReadonlySet<string>>>;
  /** Whether each user of `memberOf` is synced from on-premises (decision 74); a user whose read failed is absent. */
  roleUserSync: Read<ReadonlyMap<string, boolean>>;
}

/** All facts; the two Azure ones are undefined while Azure Resource Graph is still being read. */
export interface T0ProtectionFacts extends DirectoryFacts {
  /** The verdict on every custom role of the tenant (ADR 0025), from the shared read, never a copy: a T0 one's holders are listed like a T0 built-in role's. */
  customRoles: Read<CustomRoleVerdict[]>;
  azure: Read<AzureGroupGrant[]> | undefined;
  /** ADR 0014: the groups whose Azure rights that control access or take over an identity reach more than one subscription, and the rest. */
  azurePreconditions: Read<AzurePreconditionFacts> | undefined;
}

/** The naming convention in force, or why it is not known yet (instance settings unread). */
export type NamingInput = { convention: GroupNamingConvention } | { hold: string; pending: boolean };

// ── Result ──────────────────────────────────────────────────────────────

/** One protection cell. `notApplicable`: the protection cannot exist for the object (decision 74). */
export type Check =
  | { state: "yes" }
  | { state: "no" }
  | { state: "unknown"; reason: string }
  | { state: "notApplicable"; reason: string };

export type ProtectionObjectKind = "group" | "user" | "application" | "servicePrincipal";

export interface ProtectionRow {
  kind: ProtectionObjectKind;
  id: string;
  /** Null when the object could not be read: the id is then all there is. */
  displayName: string | null;
  /** UPN of an account. */
  subtitle?: string;
  /** T1 only for admin accounts (decision 26 d) and apps (spec hard-deletion-protection-job, decision 35). */
  tier: Extract<Tier, "t0" | "t1">;
  /** Decision 52: why the object is in the list, one line per reason. */
  listedBecause: string[];
  /** Null: the column does not apply (applications and service principals, decision 27). */
  roleAssignment: Check | null;
  hardDeletion: Check;
  /** Groups only: dynamic membership, so it can never become role-assignable (decision 62). */
  dynamic?: boolean;
  /**
   * What the run could not read about the object, in plain words: an account's sync state, or whether
   * Microsoft owns a service principal. The page judges the object like any other; the Hard Deletion
   * Protection job skips it (spec hard-deletion-protection-job, decisions 27, 38).
   */
  readUnknown?: string;
}

/** A source that could not be read in full (decision 33), or is still being read. */
export interface SourceNote {
  label: string;
  reason: string;
  pending?: boolean;
  /** Read silently only and needs a sign-in, which T0 Protection's own read asks for (decision 10b). */
  signInRequired?: boolean;
  /**
   * What the gap means for the account rows, which also make the admin accounts (ADR 0027):
   * "unread" lists no account at all, "partial" may leave some out. Absent: no account is missing.
   */
  accounts?: "unread" | "partial";
  /** The gap may leave application or service principal rows out (the T1 Hard Deletion Protection task counts them). */
  apps?: true;
}

export interface T0Protection {
  rows: ProtectionRow[];
  notes: SourceNote[];
  /** Decision 34: no Entra ID P2, so admin accounts come from active assignments only. */
  activeOnly: boolean;
  /** What turns a T1 role into a takeover path here (ADR 0012, ADR 0014): a section of its own. */
  preconditions: TakeoverPreconditions;
}

/**
 * The table's default order (spec t0-protection-tasks, decision 20): an open takeover path first,
 * then a check that could not be read, then a missing Hard Deletion Protection alone, then
 * protected rows.
 */
function severityRank(r: ProtectionRow): number {
  if (r.roleAssignment?.state === "no") return 0;
  if (r.roleAssignment?.state === "unknown" || r.hardDeletion.state === "unknown") return 1;
  if (r.hardDeletion.state === "no") return 2;
  return 3;
}

// ── Selections the reads use to bound their fan-out ─────────────────────

/** T0 or T1 for an Entra role, else null (T2 or Unclassified). */
function adminTier(roleDefinitionId: string): "t0" | "t1" | null {
  const tier = entraRoleTier(roleDefinitionId);
  return tier === "t0" || tier === "t1" ? tier : null;
}

/** Decision 56: keep the rows whose role controls access or takes over an identity and whose scope is a management group. */
export function azureCountedRows(rows: readonly AzureRoleRow[]): (AzureRoleRow & { managementGroupId: string })[] {
  return rows.flatMap((r) => {
    const scope = parseAzureScope(r.scope);
    return scope.managementGroupId && azureRoleControlsOrTakesOver(r.roleDefGuid)
      ? [{ ...r, managementGroupId: scope.managementGroupId }]
      : [];
  });
}

/**
 * Decision 26 e: the service principals holding T0 or T1 Microsoft Graph application permissions,
 * with those permissions' names (spec hard-deletion-protection-job, decision 35). Matched by appRole
 * id on Microsoft Graph (decision 5). A holder of any T0 permission is T0 and lists its T0 ones only.
 */
export function graphPermissionHolders(grants: readonly GraphPermissionGrant[]): GraphPermissionHolder[] {
  const holders = new Map<string, { displayName: string; t0: string[]; t1: string[] }>();
  for (const g of grants) {
    if (g.principalType !== "ServicePrincipal") continue;
    const permission = { id: g.appRoleId };
    const tier = applicationPermissionTier(MICROSOFT_GRAPH_APP_ID, permission);
    if (tier !== "t0" && tier !== "t1") continue;
    const holder = holders.get(g.principalId) ?? { displayName: g.principalDisplayName || g.principalId, t0: [], t1: [] };
    holder[tier].push(applicationPermissionEntry(MICROSOFT_GRAPH_APP_ID, permission)?.name ?? g.appRoleId);
    holders.set(g.principalId, holder);
  }
  return [...holders].map(([id, h]) =>
    h.t0.length > 0
      ? { id, displayName: h.displayName, tier: "t0", permissions: h.t0 }
      : { id, displayName: h.displayName, tier: "t1", permissions: h.t1 },
  );
}

// ── The rows ────────────────────────────────────────────────────────────

const YES: Check = { state: "yes" };
const NO: Check = { state: "no" };
/** Decision 74 (Microsoft Learn: Hard Deletion Protection covers cloud-only users and groups). */
const SYNCED: Check = {
  state: "notApplicable",
  reason: "Synced from on-premises: Hard Deletion Protection covers cloud-only users and groups.",
};

/** An "unknown" cell with its reason. */
function unknown(reason: string): Check {
  return { state: "unknown", reason };
}

/** Whether a directory object is a user (by its OData type). */
export function isUser(p: DirectoryPrincipal | null | undefined): boolean {
  return Boolean(p?.["@odata.type"]?.endsWith(".user"));
}

/** Whether a directory object is a service principal (by its OData type). */
export function isServicePrincipal(p: DirectoryPrincipal | null | undefined): boolean {
  return Boolean(p?.["@odata.type"]?.endsWith(".servicePrincipal"));
}

/** Whether a directory object is a group (by its OData type). */
function isGroup(p: DirectoryPrincipal): boolean {
  return Boolean(p["@odata.type"]?.endsWith(".group"));
}

/** Same principal, role and scope: how an assignment finds its schedule instance. */
export function grantKey(g: { principalId: string; roleDefinitionId: string; directoryScopeId?: string | null }): string {
  return `${g.principalId}|${g.roleDefinitionId}|${g.directoryScopeId ?? "/"}`.toLowerCase();
}

interface AccountDraft {
  principal: DirectoryPrincipal;
  tiers: Tier[];
  because: string[];
  /** Per direct active T0/T1 role: permanent (true), not (false), or why that is unknown. */
  permanence: (boolean | string)[];
}

/**
 * Build the T0 Protection rows from the facts. Decisions 26–35 and 62–63, in the order the
 * spec lists the objects: (a) Conditional Access groups, (b) groups with Azure rights that control access or take over an identity, (c) T0 groups
 * by name, (d) admin accounts, (e) applications and service principals.
 */
export function buildT0Protection(facts: T0ProtectionFacts, naming: NamingInput): T0Protection {
  const notes: SourceNote[] = [];
  const note = (label: string, reason: string, pending?: boolean) =>
    notes.push(pending ? { label, reason, pending } : { label, reason });
  /** A gap in the account rows (ADR 0027): the admin accounts outside T0 Protection hang on it. */
  const accountNote = (label: string, reason: string, accounts: "unread" | "partial" = "partial") =>
    notes.push({ label, reason, accounts });

  const groups = new Map<string, { lookup: GroupLookup; because: string[] }>();
  const addGroup = (lookup: GroupLookup, because: string) => {
    const entry = groups.get(lookup.id);
    if (!entry) groups.set(lookup.id, { lookup, because: [because] });
    else {
      entry.because.push(because);
      if ("unreadable" in entry.lookup) entry.lookup = lookup;
    }
  };

  // (a) Groups included in or excluded from a Conditional Access policy.
  const CA = "Groups in Conditional Access policies";
  if (!facts.caPolicies.ok) note(CA, facts.caPolicies.reason);
  else if (!facts.caGroups.ok) note(CA, facts.caGroups.reason);
  else {
    const lookups = facts.caGroups.value;
    for (const policy of facts.caPolicies.value) {
      const users = policy.conditions.users;
      for (const [ids, usage] of [[users?.includeGroups, "included"], [users?.excludeGroups, "excluded"]] as const) {
        for (const id of ids ?? []) {
          const lookup = lookups.get(id);
          // Absent: the group was deleted and the policy still names it; nothing to protect.
          if (lookup) addGroup(lookup, `Conditional Access: ${policy.displayName} (${usage})`);
        }
      }
    }
  }

  // (b) Groups holding an Azure role that controls access or takes over an identity at a management group.
  const AZURE = "Groups with Azure rights that control access or take over an identity at a management group";
  if (facts.azure === undefined) note(AZURE, "Reading Azure Resource Graph…", true);
  else if (!facts.azure.ok)
    notes.push({ label: AZURE, reason: facts.azure.reason, ...(facts.azure.signInRequired ? { signInRequired: true } : {}) });
  else {
    for (const g of facts.azure.value) {
      const role = azureRoleEntry(g.roleDefinitionId)?.name ?? "an Azure role that controls access or takes over an identity";
      const at = g.managementGroupName ?? `management group ${g.managementGroupId}`;
      addGroup(g.group, `Azure: ${role} at ${at}`);
    }
  }

  // (c) T0 groups according to the naming convention.
  const NAMING = "T0 groups by naming convention";
  if ("hold" in naming) note(NAMING, naming.hold, naming.pending);
  else if (!facts.prefixGroups.ok) note(NAMING, facts.prefixGroups.reason);
  else {
    for (const g of facts.prefixGroups.value) {
      const parsed = parseGroupName(g.displayName, naming.convention);
      if (parsed.tier !== "t0") continue;
      addGroup(g, `Naming convention: T0 (${[parsed.family, parsed.roleName].filter(Boolean).join(" ")})`);
    }
  }

  // (d) Admin accounts: every user with an eligible or active T0/T1 role, also through a group.
  const accounts = new Map<string, AccountDraft>();
  const addAccount = (principal: DirectoryPrincipal, tier: Tier, because: string): AccountDraft => {
    const account = accounts.get(principal.id) ?? { principal, tiers: [], because: [], permanence: [] };
    account.tiers.push(tier);
    account.because.push(because);
    accounts.set(principal.id, account);
    return account;
  };
  let activeOnly = false;
  // Synced users (decision 74): read per listed user, since `$expand=principal` does not
  // project the sync state; the members and owners reads add theirs below. `syncKnown`: the
  // accounts whose sync state any read answered (spec hard-deletion-protection-job, decision 27).
  const roleUserSync = facts.roleUserSync.ok ? [...facts.roleUserSync.value] : [];
  const syncedUsers = new Set(roleUserSync.filter(([, synced]) => synced).map(([id]) => id));
  const syncKnown = new Set(roleUserSync.map(([id]) => id));
  // (e) Service principals, one row each whatever the reasons: T0 and T1 Graph application permissions,
  // and T0 and T1 directory roles held directly or as a member or owner of a role-holding group
  // (decisions 91, 96; spec hard-deletion-protection-job, decision 35). T0 when any reason is T0.
  const servicePrincipals = new Map<string, { displayName: string; because: string[]; tiers: Tier[] }>();
  const addServicePrincipal = (id: string, displayName: string, because: string, tier: "t0" | "t1") => {
    const sp = servicePrincipals.get(id) ?? { displayName, because: [], tiers: [] };
    sp.because.push(because);
    sp.tiers.push(tier);
    servicePrincipals.set(id, sp);
  };

  const ADMINS = "Admin accounts";
  if (!facts.activeRoles.ok) accountNote(ADMINS, facts.activeRoles.reason, "unread");
  else {
    // Groups holding T0/T1 roles: their members, owners and PIM for Groups eligibles follow.
    const holders = new Map<string, { name: string; tiers: Tier[]; roles: string[] }>();
    const instances = facts.activeInstances;
    const instanceKeys = new Set<string>();
    const permanentKeys = new Set<string>();
    if (instances.ok) {
      for (const i of instances.value) {
        if (i.memberType && i.memberType !== "Direct") continue;
        instanceKeys.add(grantKey(i));
        if (i.assignmentType?.toLowerCase() === "assigned" && !i.endDateTime) permanentKeys.add(grantKey(i));
      }
    }
    // Decision 29: only a permanently active role counts; an activation or an end date never does.
    const permanence = (g: RoleGrant): boolean | string => {
      if (!instances.ok) {
        // Without P2 there is no PIM, so no activation and no end date: every active role is standing.
        if (instances.unlicensed) return true;
        return `Whether an active role is permanent could not be read: ${instances.reason}`;
      }
      if (permanentKeys.has(grantKey(g))) return true;
      if (instanceKeys.has(grantKey(g))) return false;
      return "No PIM schedule was found for an active role, so whether it is permanent is unknown.";
    };
    const scopeText = (scopeId: string | null | undefined): string => {
      if (!scopeId || scopeId === "/") return "";
      const au = scopeId.match(/^\/administrativeUnits\/(.+)$/)?.[1];
      if (!au) return ", scoped to one object";
      const name = facts.scopeNames.get(au);
      return name ? `, administrative unit ${name}` : ", an administrative unit";
    };

    // Custom roles (ADR 0025): T0 when a consent policy they name admits a T0 Graph application
    // permission. Unread or Unknown is named, never taken as "not T0".
    const customRoles = new Map(facts.customRoles.ok ? facts.customRoles.value.map((v) => [v.roleId.toLowerCase(), v]) : []);
    if (!facts.customRoles.ok)
      accountNote("Custom roles", `Custom roles could not be read, so the holders of a T0 custom role may be missing: ${facts.customRoles.reason}`);
    const unknownRoles = new Set<string>();

    const take = (g: RoleGrant, state: "active" | "eligible") => {
      const p = g.principal;
      if (!p || g.memberType === "Group") return;
      // Graph's role ids come in either case, as in roleTierLookup.
      const custom = customRoles.get(g.roleDefinitionId.toLowerCase());
      if (custom && custom.tier === undefined && !unknownRoles.has(custom.roleId)) {
        unknownRoles.add(custom.roleId);
        accountNote(`Custom role ${custom.displayName}`, `Whether it is T0 is unknown, so its holders are not listed. ${custom.reason}`);
      }
      const tier = custom ? (custom.tier === "t0" ? "t0" : null) : adminTier(g.roleDefinitionId);
      if (!tier) return;
      const role = custom
        ? `${TIER_LABEL_SHORT[tier]} role ${custom.displayName} (custom role, T0 through consent policy ${custom.policy}; ${state}${scopeText(g.directoryScopeId)})`
        : `${TIER_LABEL_SHORT[tier]} role ${entraRoleEntry(g.roleDefinitionId)?.name ?? g.roleDefinitionId} (${state}${scopeText(g.directoryScopeId)})`;
      if (isUser(p)) {
        const account = addAccount(p, tier, role);
        if (state === "active") account.permanence.push(permanence(g));
      } else if (isGroup(p)) {
        const holder = holders.get(g.principalId) ?? { name: p.displayName || g.principalId, tiers: [], roles: [] };
        holder.tiers.push(tier);
        holder.roles.push(role);
        holders.set(g.principalId, holder);
      } else if (isServicePrincipal(p)) addServicePrincipal(p.id, p.displayName || p.id, role, tier);
    };
    for (const g of facts.activeRoles.value) take(g, "active");
    if (facts.eligibleRoles.ok) for (const g of facts.eligibleRoles.value) take(g, "eligible");
    else if (facts.eligibleRoles.unlicensed) activeOnly = true;
    else accountNote("Eligible role assignments", facts.eligibleRoles.reason);

    for (const [groupId, holder] of holders) {
      const tier = highestTier(holder.tiers) === "t0" ? "t0" : "t1";
      const via = (relation: string) => `Through ${holder.name} (${relation}): ${holder.roles.join("; ")}`;
      for (const [read, relation] of [[facts.members, "member"], [facts.owners, "owner"]] as const) {
        if (!read.ok) continue; // one note for the whole read, below
        const users = read.value.get(groupId);
        if (!Array.isArray(users)) accountNote(`The ${relation}s of ${holder.name}`, users ?? "Not read.");
        else
          for (const u of users) {
            if (isServicePrincipal(u)) addServicePrincipal(u.id, u.displayName || u.id, via(relation), tier);
            if (!isUser(u)) continue;
            addAccount(u, tier, via(relation));
            if (u.onPremisesSyncEnabled === true) syncedUsers.add(u.id);
            if (u.onPremisesSyncEnabled !== undefined) syncKnown.add(u.id);
          }
      }
      if (facts.groupEligibility.ok) {
        const eligible = facts.groupEligibility.value.get(groupId);
        if (!Array.isArray(eligible)) accountNote(`PIM for Groups eligibility of ${holder.name}`, eligible ?? "Not read.");
        else
          for (const e of eligible)
            if (e.principal && isUser(e.principal)) addAccount(e.principal, tier, via(`eligible ${e.accessId ?? "member"} through PIM for Groups`));
      }
    }
    if (!facts.groupEligibility.ok) {
      if (facts.groupEligibility.unlicensed) activeOnly = true;
      else if (holders.size > 0) accountNote("PIM for Groups eligibility", facts.groupEligibility.reason);
    }

    for (const [read, what] of [[facts.members, "members"], [facts.owners, "owners"]] as const)
      if (!read.ok && holders.size > 0) accountNote(`The ${what} of role-holding groups`, read.reason);
  }

  /**
   * Decisions 86, 92: why a membership may be one PIM for Groups grants (an activation), or null
   * when it is standing. A member or owner also eligible for the same group is unknown, never
   * "no": telling a standing membership from an activation needs the assignment-schedule scope.
   */
  const activationGap = (userId: string, group: GroupRef, relation: "member" | "owner"): string | null => {
    const read = facts.groupEligibility;
    // Read for role-holding groups and for every role-assignable group a listed account is in;
    // without P2 there is no PIM for Groups.
    if (!read.ok) return read.unlicensed ? null : `PIM for Groups eligibility could not be read: ${read.reason}`;
    const eligible = read.value.get(group.id);
    if (typeof eligible === "string") return `PIM for Groups eligibility could not be read: ${eligible}`;
    return eligible?.some((e) => e.principalId === userId && (e.accessId ?? "member") === relation)
      ? `${relation === "member" ? "Member" : "Owner"} of ${group.displayName} and eligible for it through PIM for Groups: IDemFlow cannot tell a standing membership from an activation.`
      : null;
  };
  /**
   * Decisions 29, 86, 87, 92: whether an account is a member or owner of a role-assignable group,
   * or why that is unknown. Only a membership known to be standing counts.
   */
  const membership = (userId: string): boolean | string => {
    let gap: string | undefined;
    for (const [read, relation] of [[facts.memberOf, "member"], [facts.ownedObjects, "owner"]] as const) {
      const groups = read.ok ? (read.value.get(userId) ?? "Not read.") : read.reason;
      if (typeof groups === "string") {
        gap ??= `Which groups it ${relation === "member" ? "is a member of" : "owns"} could not be read: ${groups}`;
        continue;
      }
      for (const g of groups) {
        if (g.isAssignableToRole !== true) continue;
        const activation = activationGap(userId, g, relation);
        if (activation === null) return true;
        gap ??= activation;
      }
    }
    return gap ?? false;
  };

  // (e) Applications and service principals holding T0 or T1 Graph application permissions; the
  // ones holding T0 or T1 directory roles were added under (d).
  if (!facts.graphPermissions.ok)
    notes.push({ label: "Applications with T0 or T1 Graph permissions", reason: facts.graphPermissions.reason, apps: true });
  else
    for (const sp of facts.graphPermissions.value)
      for (const p of sp.permissions) addServicePrincipal(sp.id, sp.displayName, `${TIER_LABEL_SHORT[sp.tier]} Graph permission ${p}`, sp.tier);

  const apps: ProtectionRow[] = [];
  const listedApps: ListedApp[] = [];
  const registrations = facts.servicePrincipalApps;
  for (const [id, sp] of servicePrincipals) {
    const tier = sp.tiers.includes("t0") ? "t0" : "t1";
    apps.push(appRow("servicePrincipal", id, sp.displayName, sp.because, tier, facts));
    // Null is "no app registration here", so a missing entry must not read as it.
    const application: AppRegistration = !registrations.ok
      ? { unreadable: registrations.reason }
      : registrations.value.has(id)
        ? (registrations.value.get(id) ?? null)
        : { unreadable: "Not read." };
    // Owners are read for T0 apps only, so only they are judged for the takeover preconditions (ADR 0012).
    if (tier === "t0") listedApps.push({ id, displayName: sp.displayName, because: sp.because, application });
    if (application && "unreadable" in application)
      notes.push({ label: `The app registration of ${sp.displayName}`, reason: application.unreadable, apps: true });
    else if (application)
      apps.push(appRow("application", application.id, application.displayName, sp.because.map((b) => `Its service principal: ${b}`), tier, facts));
  }

  const rows: ProtectionRow[] = [
    ...[...groups.values()].map(({ lookup, because }) => groupRow(lookup, because, facts)),
    ...[...accounts.values()].map((a) => accountRow(a, facts, membership(a.principal.id), syncedUsers, syncKnown)),
    ...apps,
  ];
  rows.sort(
    (a, b) =>
      severityRank(a) - severityRank(b) ||
      a.tier.localeCompare(b.tier) ||
      (a.displayName ?? a.id).localeCompare(b.displayName ?? b.id),
  );
  // The same verdict the account column gives (decision 29), for the owners of listed applications.
  const protectedByRoleAssignment = (userId: string): boolean | string => {
    const member = membership(userId);
    const permanence = accounts.get(userId)?.permanence ?? [];
    if (member === true || permanence.includes(true)) return true;
    if (typeof member === "string") return member;
    // Unread role assignments are no "holds no role".
    if (!facts.activeRoles.ok) return `Whether it holds a permanently active role could not be read: ${facts.activeRoles.reason}`;
    return permanence.find((p): p is string => typeof p === "string") ?? false;
  };
  const preconditions = buildTakeoverPreconditions({
    azure: facts.azurePreconditions,
    apps: listedApps,
    appOwners: facts.appOwners,
    protectedByRoleAssignment,
    // The reads that decide which applications are listed at all: unread, the list may miss some.
    appsUnread: [facts.graphPermissions, facts.activeRoles].flatMap((r) => (r.ok ? [] : [r.reason])),
  });
  return { rows, notes, activeOnly, preconditions };
}

/**
 * The Hard Deletion Protection cell of one object. `synced`: known to be synced from
 * on-premises, so the protection does not apply (decision 74); unknown sync state is judged
 * like a cloud-only object.
 */
function hardDeletion(facts: DirectoryFacts, kind: HdpKind, id: string, synced = false): Check {
  if (synced) return SYNCED;
  const read = facts.hdp[kind];
  if (!read.ok) return unknown(`Hard Deletion Protection could not be read: ${read.reason}`);
  return read.value.has(id) ? YES : NO;
}

/** A group row: protected when role-assignable (decision 28); Hard Deletion Protection required. */
function groupRow(lookup: GroupLookup, listedBecause: string[], facts: DirectoryFacts): ProtectionRow {
  const readable = !("unreadable" in lookup);
  const roleAssignment = !readable
    ? unknown(`The group could not be read: ${lookup.unreadable}`)
    : lookup.isAssignableToRole === true
      ? YES
      : NO;
  const hd = hardDeletion(facts, "groups", lookup.id, readable && lookup.onPremisesSyncEnabled === true);
  return {
    kind: "group",
    id: lookup.id,
    displayName: readable ? lookup.displayName : null,
    tier: "t0",
    listedBecause,
    roleAssignment,
    hardDeletion: hd,
    dynamic: readable && lookup.groupTypes?.includes("DynamicMembership") === true,
  };
}

/**
 * An admin account row (decision 29): protected only as a member or owner of a role-assignable
 * group (`membership`: yes, no, or why that is unknown), or by a permanently active T0/T1 role.
 * Hard Deletion Protection is required for T0 and a hint for T1 (decision 30).
 */
function accountRow(
  account: AccountDraft,
  facts: DirectoryFacts,
  membership: boolean | string,
  syncedUsers: ReadonlySet<string>,
  syncKnown: ReadonlySet<string>,
): ProtectionRow {
  const { principal } = account;
  const tier = highestTier(account.tiers) === "t0" ? "t0" : "t1";
  const gap = typeof membership === "string" ? membership : account.permanence.find((p): p is string => typeof p === "string");
  const roleAssignment = membership === true || account.permanence.includes(true) ? YES : gap ? unknown(gap) : NO;
  const synced = syncedUsers.has(principal.id) || principal.onPremisesSyncEnabled === true;
  const hd = hardDeletion(facts, "users", principal.id, synced);
  return {
    kind: "user",
    id: principal.id,
    displayName: principal.displayName || principal.userPrincipalName || null,
    subtitle: principal.userPrincipalName ?? undefined,
    tier,
    listedBecause: account.because,
    roleAssignment,
    hardDeletion: hd,
    ...(syncKnown.has(principal.id) ? {} : { readUnknown: "Its sync state could not be read." }),
  };
}

/** Spec hard-deletion-protection-job, decision 36: Microsoft's own service principal, protected by Microsoft's own lifecycle. */
const MICROSOFT_APP: Check = { state: "notApplicable", reason: "Microsoft's own app" };

/**
 * An application or service principal row: Hard Deletion Protection only (decision 27), required for
 * T0 and a hint for T1 (spec hard-deletion-protection-job, decision 35); not applicable to a service
 * principal owned by Microsoft (decision 36); one whose ownership was not read is marked for the job (decision 38).
 */
function appRow(
  kind: "application" | "servicePrincipal",
  id: string,
  displayName: string,
  listedBecause: string[],
  tier: "t0" | "t1",
  facts: DirectoryFacts,
): ProtectionRow {
  const microsoft = kind === "servicePrincipal" ? facts.microsoftServicePrincipals.get(id) : false;
  const hd = microsoft ? MICROSOFT_APP : hardDeletion(facts, kind === "application" ? "applications" : "servicePrincipals", id);
  return {
    kind,
    id,
    displayName,
    tier,
    listedBecause,
    roleAssignment: null,
    hardDeletion: hd,
    ...(microsoft === undefined ? { readUnknown: "Whether Microsoft owns it could not be read." } : {}),
  };
}

// ── KPIs (decision 36) ──────────────────────────────────────────────────

/** A KPI count: rows that are "no", rows that are unknown, and whether every source was read. */
export interface KpiCount {
  count: number;
  unknown: number;
  complete: boolean;
}

/** The three protection KPIs of the Tiering Overview. */
export function protectionKpis(p: T0Protection): {
  t0WithoutRoleAssignment: KpiCount;
  t0WithoutHardDeletion: KpiCount;
  unprotectedAccounts: KpiCount;
} {
  const complete = p.notes.length === 0;
  const tally = (rows: ProtectionRow[], cell: (r: ProtectionRow) => Check | null): KpiCount => ({
    count: rows.filter((r) => cell(r)?.state === "no").length,
    unknown: rows.filter((r) => cell(r)?.state === "unknown").length,
    complete,
  });
  const t0 = p.rows.filter((r) => r.tier === "t0");
  return {
    t0WithoutRoleAssignment: tally(t0, (r) => r.roleAssignment),
    t0WithoutHardDeletion: tally(t0, (r) => r.hardDeletion),
    unprotectedAccounts: tally(
      p.rows.filter((r) => r.kind === "user"),
      (r) => r.roleAssignment,
    ),
  };
}
