/**
 * Takeover preconditions: where the tenant turns a T1 role into a path to Global
 * Administrator (ADR 0012, ADR 0014). Shown as a section of its own on T0 Protection.
 *
 * Two preconditions are read: a group that is not role-assignable and whose Azure rights that
 * control access or take over an identity reach more than one subscription, and an application
 * with T0 rights that an unprotected account owns. Which T1 roles and application permissions
 * each one opens comes from the tier data (`takeoverPreconditions`), never from this file.
 *
 * Unknown is never "no gap": what could not be read becomes a row in state "unknown" or a
 * note, and the count then reads "≥ N".
 *
 * Pure. Read-only like the page: nothing here, or in the reads, changes the tenant.
 */

import { parseAzureScope } from "@/lib/graph/armScope";
import { azureRoleControlsOrTakesOver, azureRoleEntry, openedBy, type TakeoverPrecondition } from "@/lib/tiering/roleTiering";
import type {
  AppRegistration,
  AzureRoleRow,
  DirectoryPrincipal,
  KpiCount,
  ProtectionGroup,
  Read,
  SourceNote,
} from "@/lib/tiering/t0Protection";

// ── Facts ───────────────────────────────────────────────────────────────

/** Where one group holds Azure roles that control access or take over an identity: at management groups, at subscriptions, or only below. */
export interface AzureReach {
  managementGroups: { id: string; roleDefGuid: string }[];
  subscriptions: { id: string; roleDefGuid: string }[];
}

/** One Azure role that controls access or takes over an identity assignment of a group, at a management group or at a subscription. */
export interface AzureReachGrant {
  roleDefinitionId: string;
  level: "managementGroup" | "subscription";
  scopeId: string;
  scopeName?: string;
}

/** What the Azure read hands in for the preconditions: only groups that still exist. */
export interface AzurePreconditionFacts {
  /** The groups whose Azure rights that control access or take over an identity reach more than one subscription, role-assignable or not. */
  reaching: { group: ProtectionGroup; grants: AzureReachGrant[] }[];
  /** The other groups holding an Azure role that controls access or takes over an identity: at one subscription, or below. */
  others: ProtectionGroup[];
}

/** A listed T0 service principal with its app registration here, as T0 Protection lists them. */
export interface ListedApp {
  id: string;
  displayName: string;
  /** Why T0 Protection lists it: its T0 permissions and roles. */
  because: string[];
  application: AppRegistration;
}

/** Owners per object id (service principal or app registration), or why they could not be read. */
export type OwnersByObject = ReadonlyMap<string, DirectoryPrincipal[] | string>;

// ── Result ──────────────────────────────────────────────────────────────

export interface PreconditionFinding {
  kind: "group" | "application";
  id: string;
  displayName: string;
  /** The gap, one line per fact; for an unknown row, why it could not be judged. */
  gap: string[];
  /** The T1 roles the gap turns into a takeover path, by name. */
  roles: string[];
  /** The T1 application permissions it turns into one, by name (spec decision 36). */
  permissions: string[];
  /** What to do, one sentence each. Empty on an unknown row. */
  advice: string[];
  state: "finding" | "unknown";
}

export interface TakeoverPreconditions {
  findings: PreconditionFinding[];
  /**
   * How many other groups that are not role-assignable hold an Azure right that controls access or takes over an identity at one
   * subscription or below. They are not findings (ADR 0014). Undefined while Azure is read
   * or where it could not be.
   */
  otherGroups: number | undefined;
  /**
   * How many groups synced from on-premises hold an Azure right that controls access or takes over an identity. They are left out of
   * both: their members are managed in Active Directory, where the Entra roles a finding
   * names change nothing. Undefined like `otherGroups`.
   */
  syncedGroups: number | undefined;
  notes: SourceNote[];
}

/** What each finding asks the admin to do. */
export const PRECONDITION_FIX = {
  group:
    "Replace it with a role-assignable group: create the group again as role-assignable, then move its members and assignments over. A tenant holds at most 500 role-assignable groups.",
  dynamicGroup:
    "Dynamic group: it can never become role-assignable. Replace it with an assigned, role-assignable group. A tenant holds at most 500 role-assignable groups.",
  owner: "Remove the owner, or protect the owner's account: add it to a role-assignable group.",
} as const;

/**
 * Each precondition in words that complete "Its path to Global Administrator needs …", and
 * whether T0 Protection reads it in the live tenant. Role Classification shows this per role.
 */
export const PRECONDITION_TEXT: Record<TakeoverPrecondition, { needs: string; read: boolean }> = {
  azureGroup: {
    needs: "a group that is not role-assignable and whose Azure rights that control access or take over an identity reach more than one subscription",
    read: true,
  },
  ownedApp: { needs: "an unprotected account that owns an application with T0 rights", read: true },
  accessPackage: { needs: "an access package that grants a T0 role", read: false },
  devOpsPipeline: { needs: "an Azure DevOps pipeline with privileged Azure rights", read: false },
  recentRevocation: { needs: "a privileged grant revoked, or an admin disabled, within the last seven days", read: false },
};

/** What IDemFlow does not read, shown with the section whatever it found. */
export const PRECONDITIONS_NOT_READ: readonly string[] = [
  "access packages that grant a T0 role",
  "Azure DevOps pipelines with privileged Azure rights",
  "groups that are eligible for an Azure role through PIM",
  "the levels below the subscription, one by one",
  "custom Azure roles",
  "the single subscription whose group guards a managed identity with T0 rights in Entra",
];

// ── Azure groups ────────────────────────────────────────────────────────

/**
 * Per group, the management groups and subscriptions at which it holds an Azure role that
 * controls access or takes over an identity. A group whose such roles all sit at resource
 * groups or resources has an entry with
 * both lists empty: it holds such a right, only below the subscription.
 */
export function azureCountedReach(rows: readonly AzureRoleRow[]): Map<string, AzureReach> {
  const reach = new Map<string, AzureReach>();
  for (const r of rows) {
    if (!azureRoleControlsOrTakesOver(r.roleDefGuid)) continue;
    const scope = parseAzureScope(r.scope);
    // A scope the parser does not know counts as below a subscription when it lies in one (the
    // query collapses everything there into ".../below"), and is left out otherwise.
    if (scope.level === "other" && !r.scope.toLowerCase().startsWith("/subscriptions/")) continue;
    const entry = reach.get(r.principalId) ?? { managementGroups: [], subscriptions: [] };
    if (scope.level === "managementGroup" && scope.managementGroupId)
      entry.managementGroups.push({ id: scope.managementGroupId, roleDefGuid: r.roleDefGuid });
    else if (scope.level === "subscription" && scope.subscriptionId)
      entry.subscriptions.push({ id: scope.subscriptionId.toLowerCase(), roleDefGuid: r.roleDefGuid });
    reach.set(r.principalId, entry);
  }
  return reach;
}

/**
 * ADR 0014: whether a group's Azure rights that control access or take over an identity reach more than one subscription. An
 * assignment at a management group always does, whatever hangs below it; otherwise it takes
 * assignments at two or more subscriptions. Resource groups and resources do not count.
 */
export function reachesSeveralSubscriptions(reach: AzureReach): boolean {
  return reach.managementGroups.length > 0 || new Set(reach.subscriptions.map((s) => s.id)).size >= 2;
}

/** "Owner at management group Platform", or "Contributor at 5 subscriptions (A, B, C and 2 more)". */
function grantLines(grants: readonly AzureReachGrant[]): string[] {
  const lines: string[] = [];
  const subscriptionsByRole = new Map<string, string[]>();
  for (const g of grants) {
    const role = azureRoleEntry(g.roleDefinitionId)?.name ?? "an Azure role that controls access or takes over an identity";
    if (g.level === "managementGroup") lines.push(`Azure: ${role} at management group ${g.scopeName ?? g.scopeId}`);
    else subscriptionsByRole.set(role, [...(subscriptionsByRole.get(role) ?? []), g.scopeName ?? g.scopeId]);
  }
  for (const [role, names] of subscriptionsByRole) {
    const shown = names.slice(0, 3).join(", ");
    const rest = names.length > 3 ? ` and ${names.length - 3} more` : "";
    lines.push(
      names.length === 1
        ? `Azure: ${role} at subscription ${shown}`
        : `Azure: ${role} at ${names.length} subscriptions (${shown}${rest})`,
    );
  }
  return lines;
}

/** Whether a group is synced from on-premises: its members are then managed in Active Directory. */
function isSynced(group: ProtectionGroup): boolean {
  return group.onPremisesSyncEnabled === true;
}

/** The group findings and the two counts beside them. */
function azureFindings(
  azure: Read<AzurePreconditionFacts> | undefined,
  notes: SourceNote[],
): Pick<TakeoverPreconditions, "otherGroups" | "syncedGroups"> & { findings: PreconditionFinding[] } {
  const label = "Groups with Azure rights that control access or take over an identity";
  if (azure === undefined) {
    notes.push({ label, reason: "Reading Azure Resource Graph…", pending: true });
    return { findings: [], otherGroups: undefined, syncedGroups: undefined };
  }
  if (!azure.ok) {
    notes.push({ label, reason: azure.reason });
    return { findings: [], otherGroups: undefined, syncedGroups: undefined };
  }
  const { roles, permissions } = openedBy("azureGroup");
  const { reaching, others } = azure.value;
  const findings: PreconditionFinding[] = reaching
    // A role-assignable group is no gap: only a Privileged Role Administrator changes its members.
    // Nor is a synced one a gap for these roles: Entra refuses to change its members.
    .filter(({ group }) => group.isAssignableToRole !== true && !isSynced(group))
    .map(({ group, grants }) => ({
      kind: "group",
      id: group.id,
      displayName: group.displayName,
      gap: ["Not role-assignable", ...grantLines(grants)],
      roles,
      permissions,
      advice: [group.groupTypes?.includes("DynamicMembership") ? PRECONDITION_FIX.dynamicGroup : PRECONDITION_FIX.group],
      state: "finding",
    }));
  return {
    findings,
    otherGroups: others.filter((g) => g.isAssignableToRole !== true && !isSynced(g)).length,
    syncedGroups: [...reaching.map((r) => r.group), ...others].filter(isSynced).length,
  };
}

// ── Owners of T0 applications ───────────────────────────────────────────

/** Whether a directory object is a user (by its OData type). */
function isUser(p: DirectoryPrincipal): boolean {
  return Boolean(p["@odata.type"]?.endsWith(".user"));
}

/**
 * One row per listed application that an unprotected user owns, at its service principal or at
 * its app registration here. `protectedByRoleAssignment` is T0 Protection's own rule for an
 * account: true, false, or why that is unknown.
 */
function ownerFindings(
  apps: readonly ListedApp[],
  owners: Read<OwnersByObject>,
  protectedByRoleAssignment: (userId: string) => boolean | string,
  notes: SourceNote[],
): PreconditionFinding[] {
  if (apps.length === 0) return [];
  if (!owners.ok) {
    notes.push({ label: "Owners of applications with T0 rights", reason: owners.reason });
    return [];
  }
  const { roles, permissions } = openedBy("ownedApp");
  const findings: PreconditionFinding[] = [];
  for (const app of apps) {
    const unprotected: string[] = [];
    const unknown: string[] = [];
    const objects: [string, string][] = [[app.id, "enterprise application"]];
    if (app.application && "id" in app.application) objects.push([app.application.id, "app registration"]);
    else if (app.application && "unreadable" in app.application)
      unknown.push(`The app registration could not be read, so its owners are unknown: ${app.application.unreadable}`);
    for (const [objectId, what] of objects) {
      const list = owners.value.get(objectId) ?? "Not read.";
      if (typeof list === "string") {
        unknown.push(`The owners of the ${what} could not be read: ${list}`);
        continue;
      }
      // A service principal as owner is no path for Authentication Administrator.
      for (const owner of list.filter(isUser)) {
        const name = owner.displayName || owner.userPrincipalName || owner.id;
        const who = owner.userPrincipalName && owner.userPrincipalName !== name ? `${name} (${owner.userPrincipalName})` : name;
        const verdict = protectedByRoleAssignment(owner.id);
        if (verdict === false) unprotected.push(`Owner of the ${what}: ${who}, an account no role-assignable group and no permanently active role protects`);
        else if (typeof verdict === "string") unknown.push(`Owner of the ${what}: ${who}. ${verdict}`);
      }
    }
    if (unprotected.length === 0 && unknown.length === 0) continue;
    findings.push({
      kind: "application",
      id: app.id,
      displayName: app.displayName,
      gap: [...app.because, ...unprotected, ...unknown],
      roles,
      permissions,
      advice: unprotected.length > 0 ? [PRECONDITION_FIX.owner] : [],
      state: unprotected.length > 0 ? "finding" : "unknown",
    });
  }
  return findings;
}

// ── Assembly ────────────────────────────────────────────────────────────

/** The section's rows: findings first, then what could not be judged, each by name. */
export function buildTakeoverPreconditions(input: {
  azure: Read<AzurePreconditionFacts> | undefined;
  apps: readonly ListedApp[];
  appOwners: Read<OwnersByObject>;
  protectedByRoleAssignment: (userId: string) => boolean | string;
  /** Why the list of applications may be incomplete: a read that decides which ones are listed failed. */
  appsUnread?: string[];
}): TakeoverPreconditions {
  const notes: SourceNote[] = [];
  for (const reason of input.appsUnread ?? []) notes.push({ label: "Applications with T0 rights", reason });
  const azure = azureFindings(input.azure, notes);
  const findings = [...azure.findings, ...ownerFindings(input.apps, input.appOwners, input.protectedByRoleAssignment, notes)];
  findings.sort(
    (a, b) =>
      Number(a.state === "unknown") - Number(b.state === "unknown") ||
      (a.displayName ?? a.id).localeCompare(b.displayName ?? b.id),
  );
  return { findings, otherGroups: azure.otherGroups, syncedGroups: azure.syncedGroups, notes };
}

/** The KPI of the Overview and the page: findings, rows that are unknown, whether every source was read. */
export function preconditionKpi(p: TakeoverPreconditions): KpiCount {
  return {
    count: p.findings.filter((f) => f.state === "finding").length,
    unknown: p.findings.filter((f) => f.state === "unknown").length,
    complete: p.notes.length === 0,
  };
}
