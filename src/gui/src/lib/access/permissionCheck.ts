/**
 * Permission Check — the pure rules. No I/O.
 *
 * The resolver (`lib/access/resolvers/permissionCheck.ts`) reads Graph and
 * hands the raw payloads in; everything that decides WHO a row names and by
 * WHICH path lives here, so it is unit-testable.
 *
 * A run has two steps, and so does this module:
 *
 * 1. Direct holdings — who holds a selected right without any intermediary:
 *    an app role assignment, a delegated grant, an active or eligible role
 *    assignment (`apiHoldings`, `roleHoldings`).
 * 2. Paths — who reaches it through a holder: the members of a group that
 *    holds it, the eligible members and owners of that group (PIM for Groups),
 *    and the owners of the group, service principal or application that holds
 *    it (`buildRows`). Owners are a control path, not a membership: an owner
 *    can add members to a group, or credentials to an application and then
 *    sign in as it. One level deep only — the owners of the holding object,
 *    never the owners of those owners.
 *
 * Platform rules the paths follow (Microsoft documentation):
 *
 * - A service principal in a group does NOT receive the group's app roles, and
 *   group-based app role assignment does not cascade to nested groups. So a
 *   group holding an app role yields rows for its direct USER members only.
 * - A service principal CAN be a member of a role-assignable group and then
 *   holds the group's directory role; role-assignable groups cannot contain
 *   groups. So a group holding a directory role yields rows for its user and
 *   service principal members.
 * - A delegated grant is held by the CLIENT application, on behalf of either
 *   every user (admin consent) or one user (user consent) — never by the user.
 *   Admin consent is not expanded into users: it applies to all of them.
 */

import { parseDirectoryScope } from "@/lib/access/scope";
import { isMicrosoftOwned } from "@/lib/apps/microsoftTenant";
import { isPremiumLicenseError } from "@/lib/errors";
import { entraRoleTier, applicationPermissionTier, MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import type { Tier } from "@/lib/tiers";
import type { PimReadStatus } from "@/types/access";
import type {
  ApiPermissionOption,
  ApiPermissionRight,
  Holder,
  HolderKind,
  OnBehalfOf,
  PathObject,
  PathRelation,
  PermissionCheckRow,
  RightType,
  RoleOption,
  RoleRight,
  RoleScope,
} from "@/types/permissionCheck";

// ── Raw Graph shapes ─────────────────────────────────────────────────────

/** An app role as the resource service principal publishes it. */
export interface RawAppRole {
  id: string;
  value?: string | null;
  displayName?: string | null;
  isEnabled?: boolean;
  allowedMemberTypes?: string[];
}

/** A delegated permission as the resource service principal publishes it. */
export interface RawPermissionScope {
  id: string;
  value?: string | null;
  isEnabled?: boolean;
}

/** One entry of `/servicePrincipals/{resource}/appRoleAssignedTo`. */
export interface RawAppRoleAssignment {
  id: string;
  appRoleId: string;
  principalId: string;
  /** "ServicePrincipal" | "User" | "Group" */
  principalType?: string;
  principalDisplayName?: string | null;
}

/** One entry of `/oauth2PermissionGrants?$filter=resourceId eq …`. */
export interface RawDelegatedGrant {
  id: string;
  /** The client service principal's OBJECT id. */
  clientId: string;
  /** "AllPrincipals" | "Principal" */
  consentType?: string;
  /** The consenting user, for "Principal" consent. */
  principalId?: string | null;
  /** Space-separated permission VALUES — one string, not a list. */
  scope?: string | null;
}

/** An active directory role assignment. */
export interface RawRoleAssignment {
  id: string;
  roleDefinitionId: string;
  principalId: string;
  directoryScopeId?: string;
}

/** A PIM eligibility (roleEligibilityScheduleInstance). */
export interface RawRoleEligibility extends RawRoleAssignment {
  /** "Direct" | "Group" | "Inherited" */
  memberType?: string;
}

/** A PIM for Groups eligibility, principal expanded. */
export interface RawGroupEligibility {
  id: string;
  /** "member" | "owner" */
  accessId?: string;
  principalId: string;
  principal?: DirectoryObjectInfo | null;
}

/** The directory object fields the page shows — from getByIds, members or owners reads. */
export interface DirectoryObjectInfo {
  id: string;
  "@odata.type"?: string;
  displayName?: string | null;
  userPrincipalName?: string | null;
  appId?: string | null;
  servicePrincipalType?: string | null;
  accountEnabled?: boolean | null;
  appOwnerOrganizationId?: string | null;
}

// ── Catalog, presets, hints ──────────────────────────────────────────────

/**
 * Every permission name an API publishes, merged across its two kinds.
 *
 * One entry per NAME: Microsoft gives the application and the delegated
 * permission of the same name different ids, and the admin asks for the name.
 * App roles are kept whatever their `allowedMemberTypes`, because the app roles
 * of an own application are assigned to users and groups and are exactly what
 * a "who holds" question on that API is about. Disabled entries are dropped —
 * Entra keeps them on the object after the publisher retires them, and they
 * are no longer issued.
 */
export function permissionOptions(
  resourceAppId: string,
  appRoles: readonly RawAppRole[] | undefined,
  scopes: readonly RawPermissionScope[] | undefined,
): ApiPermissionOption[] {
  const byName = new Map<string, ApiPermissionOption>();
  const entry = (name: string) =>
    byName.get(name) ?? byName.set(name, { name, appRoleIds: [], hasDelegated: false, tier: null }).get(name)!;

  for (const role of appRoles ?? []) {
    if (role.isEnabled === false) continue;
    // An app role without a value carries no claim, but can still be assigned.
    const name = role.value || role.displayName;
    if (!name) continue;
    const option = entry(name);
    option.appRoleIds.push(role.id);
    // Tier applies to application permissions only (house rule), on Microsoft Graph only (ADR 0009).
    if (role.allowedMemberTypes?.includes("Application")) {
      option.tier = applicationPermissionTier(resourceAppId, { id: role.id, name }) ?? null;
    }
  }
  for (const scope of scopes ?? []) {
    if (scope.isEnabled === false || !scope.value) continue;
    entry(scope.value).hasDelegated = true;
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The two one-click selections. */
export type TierPreset = "t0" | "t0t1";

const PRESET_TIERS: Record<TierPreset, readonly Tier[]> = {
  t0: ["t0"],
  t0t1: ["t0", "t1"],
};

/** Permission names a preset ticks: those of this API whose application permission has the preset's tiers. */
export function presetPermissionNames(
  options: readonly ApiPermissionOption[],
  preset: TierPreset,
): string[] {
  const tiers = PRESET_TIERS[preset];
  return options.filter((o) => o.tier && tiers.includes(o.tier)).map((o) => o.name);
}

/** Role definition ids a preset ticks, by the role classification. */
export function presetRoleIds(roles: readonly RoleOption[], preset: TierPreset): string[] {
  const tiers = PRESET_TIERS[preset];
  return roles.filter((r) => r.tier && tiers.includes(r.tier)).map((r) => r.id);
}

const SHAREPOINT_APP_ID = "00000003-0000-0ff1-ce00-000000000000";

/**
 * The other API that publishes same-named `Sites.*` permissions, or null.
 *
 * SharePoint permissions exist twice — on Microsoft Graph and on Office 365
 * SharePoint Online, the one PnP/CSOM tooling uses (backlog P15). A run is one
 * API, so a check of only one of them would under-report, and the page says so.
 */
export function sitesHint(resourceAppId: string, names: readonly string[]): string | null {
  if (!names.some((n) => n.startsWith("Sites."))) return null;
  if (resourceAppId === MICROSOFT_GRAPH_APP_ID) return "Office 365 SharePoint Online";
  if (resourceAppId === SHAREPOINT_APP_ID) return "Microsoft Graph";
  return null;
}

// ── Step 1: direct holdings ──────────────────────────────────────────────

/** A right one principal holds without an intermediary. */
export interface DirectHolding {
  principalId: string;
  /** What Graph named the principal, for when its object cannot be resolved. */
  fallbackName?: string;
  right: string;
  rightType: RightType;
  relation: Extract<PathRelation, "direct" | "adminConsent" | "userConsent">;
  eligible: boolean;
  /** The consenting user of a user-consent grant. */
  consentUserId?: string;
  /** Directory roles: `directoryScopeId`. */
  scopeId?: string;
  /** null = Unclassified. */
  tier: Tier | null;
}

/**
 * The selected API permissions held directly: app role assignments and
 * delegated grants.
 *
 * `appRoleId` is only unique within its resource, which is why the selection
 * arrives as the options of THIS API. An app role held by a service principal
 * is an application permission; held by a user or group it is an own-app role.
 * Grant scopes are matched by WHOLE tokens — a substring match would read
 * `Mail.ReadWrite` as `Mail.Read`. Tiers are resolved here, from the API's
 * client id and the assignment's appRole id: a request carries none, and a
 * tier an older watch still stores is never read (decisions 64, 78).
 */
export function apiHoldings(
  resourceAppId: string,
  selected: readonly ApiPermissionRight[],
  assignments: readonly RawAppRoleAssignment[],
  grants: readonly RawDelegatedGrant[],
): DirectHolding[] {
  const nameByRoleId = new Map<string, string>();
  for (const option of selected) {
    for (const id of option.appRoleIds) nameByRoleId.set(id, option.name);
  }
  const names = new Set(selected.map((o) => o.name));
  const holdings: DirectHolding[] = [];

  for (const a of assignments) {
    const name = nameByRoleId.get(a.appRoleId);
    if (!name) continue;
    const isServicePrincipal = a.principalType === "ServicePrincipal";
    holdings.push({
      principalId: a.principalId,
      fallbackName: a.principalDisplayName ?? undefined,
      right: name,
      rightType: isServicePrincipal ? "application" : "appRole",
      relation: "direct",
      eligible: false,
      // The API was read, so the lookup answers a tier or Unclassified, never unknown.
      tier: isServicePrincipal ? (applicationPermissionTier(resourceAppId, { id: a.appRoleId, name }) ?? null) : null,
    });
  }

  for (const g of grants) {
    const tokens = (g.scope ?? "").split(/\s+/).filter((t) => names.has(t));
    // An unknown consentType is treated as per-user consent, as in the
    // Access Analyzer: the narrower claim is the one that cannot over-report.
    const isAdminConsent = g.consentType === "AllPrincipals";
    for (const token of new Set(tokens)) {
      holdings.push({
        principalId: g.clientId,
        right: token,
        rightType: "delegated",
        relation: isAdminConsent ? "adminConsent" : "userConsent",
        eligible: false,
        consentUserId: isAdminConsent ? undefined : (g.principalId ?? undefined),
        tier: null,
      });
    }
  }

  return holdings;
}

/**
 * The selected directory roles held directly: active and PIM-eligible
 * assignments.
 *
 * An eligibility Graph reports as inherited through a group (`memberType`
 * "Group") is dropped: the group's own eligibility is in the same result, and
 * expanding its members is `buildRows`' job — keeping both would list every
 * such member twice. Tiers are resolved from the role definition id (the
 * template id of a built-in role), like `apiHoldings`; a custom role the
 * T0 Rights Watch judged carries its own.
 */
export function roleHoldings(
  roles: readonly RoleRight[],
  active: readonly RawRoleAssignment[],
  eligible: readonly RawRoleEligibility[],
): DirectHolding[] {
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const holdings: DirectHolding[] = [];
  const add = (a: RawRoleAssignment, isEligible: boolean) => {
    const role = roleById.get(a.roleDefinitionId);
    if (!role) return;
    holdings.push({
      principalId: a.principalId,
      right: role.displayName,
      rightType: "role",
      relation: "direct",
      eligible: isEligible,
      scopeId: a.directoryScopeId ?? "/",
      tier: role.judgedTier ?? entraRoleTier(a.roleDefinitionId),
    });
  };
  for (const a of active) add(a, false);
  for (const e of eligible) {
    if (e.memberType === "Group") continue;
    add(e, true);
  }
  return holdings;
}

/** An active role assignment instance (roleAssignmentScheduleInstance). */
export interface RawAssignmentInstance {
  /** The roleAssignment this instance is the active form of. */
  roleAssignmentOriginId?: string | null;
  /** "Assigned" | "Activated" */
  assignmentType?: string | null;
}

/**
 * The active role assignments minus PIM activations — for Permission Watch,
 * where an activation is the use of an eligibility already reported, not a
 * new grant. Matched by id (`roleAssignmentOriginId`), never by principal and
 * role: someone who is eligible AND also holds a permanent active assignment
 * (a PIM bypass) must keep that assignment.
 */
export function dropActivations(
  active: readonly RawRoleAssignment[],
  instances: readonly RawAssignmentInstance[],
): RawRoleAssignment[] {
  const activated = new Set(
    instances
      .filter((i) => i.assignmentType?.toLowerCase() === "activated" && i.roleAssignmentOriginId)
      .map((i) => i.roleAssignmentOriginId),
  );
  return active.filter((a) => !activated.has(a.id));
}

/** A PIM for Groups assignment instance (privilegedAccessGroupAssignmentScheduleInstance). */
export interface RawGroupAssignmentInstance {
  principalId: string;
  /** "member" | "owner" */
  accessId?: string | null;
  /** "assigned" | "activated" — Microsoft's samples capitalise it, so compare case-insensitively. */
  assignmentType?: string | null;
}

/**
 * The rows minus PIM for Groups activations — for Permission Watch. An
 * activation makes the user a real member or owner of the group for its
 * duration, so the group read lists them; the eligibility they activated is
 * already a row of its own. Matched by principal AND relation, so a
 * permanent membership next to an eligible one (a PIM bypass) stays.
 */
export function dropGroupActivations(
  rows: readonly PermissionCheckRow[],
  instancesByGroup: ReadonlyMap<string, readonly RawGroupAssignmentInstance[] | null>,
): PermissionCheckRow[] {
  const activated = new Set<string>();
  for (const [groupId, instances] of instancesByGroup) {
    for (const i of instances ?? []) {
      if (i.assignmentType?.toLowerCase() === "activated") activated.add(`${groupId}|${i.accessId}|${i.principalId}`);
    }
  }
  return rows.filter(
    (r) =>
      r.eligible ||
      r.via?.kind !== "group" ||
      (r.relation !== "member" && r.relation !== "owner") ||
      !activated.has(`${r.via.id}|${r.relation}|${r.holder.id}`),
  );
}

/**
 * Fold one failed PIM read into the run's PIM status. A missing licence is a
 * fact about the tenant and wins over any other failure, in either order; any
 * other failure is a gap in this result.
 */
export function nextPimStatus(current: PimReadStatus, err: unknown): PimReadStatus {
  if (isPremiumLicenseError(err)) return "unlicensed";
  return current === "ok" ? "unreadable" : current;
}

// ── Step 2: paths ────────────────────────────────────────────────────────

/** Everything read after step 1, keyed for `buildRows`. */
export interface PathReads {
  /** Directory objects by id: holders, consenting users, scoped objects and administrative units. */
  objects: ReadonlyMap<string, DirectoryObjectInfo>;
  /** Group id → members. `null` = the read failed; absent = not read. */
  members: ReadonlyMap<string, readonly DirectoryObjectInfo[] | null>;
  /** `ownersKey(…)` → owners. `null` = the read failed; absent = not read. */
  owners: ReadonlyMap<string, readonly DirectoryObjectInfo[] | null>;
  /** Group id → PIM for Groups eligibilities. `null` = the read failed; absent = not read. */
  groupEligibility: ReadonlyMap<string, readonly RawGroupEligibility[] | null>;
}

/** Key of an owners read: a group, a service principal, or an application by client id. */
export function ownersKey(kind: PathObject["kind"], id: string): string {
  return `${kind}:${id}`;
}

/** The holder a directory object describes. */
export function toHolder(object: DirectoryObjectInfo): Holder {
  const type = object["@odata.type"] ?? "";
  let kind: HolderKind = "unknown";
  if (type.endsWith(".user")) kind = "user";
  else if (type.endsWith(".group")) kind = "group";
  // An agent identity is a service principal subtype with its own @odata.type.
  else if (type.endsWith(".servicePrincipal") || type.endsWith(".agentIdentity"))
    kind = object.servicePrincipalType === "ManagedIdentity" ? "managedIdentity" : "servicePrincipal";

  const isServicePrincipal = kind === "servicePrincipal" || kind === "managedIdentity";
  return {
    id: object.id,
    displayName: object.displayName || object.userPrincipalName || object.id,
    kind,
    subtitle: (kind === "user" ? object.userPrincipalName : object.appId) ?? undefined,
    isMicrosoft: isServicePrincipal && isMicrosoftOwned(object.appOwnerOrganizationId),
    isDisabled: isServicePrincipal && object.accountEnabled === false,
  };
}

/** A holder whose object could not be resolved keeps its row, named as Graph named it. */
function unresolvedHolder(id: string, name?: string): Holder {
  return { id, displayName: name ?? id, kind: "unknown", isMicrosoft: false, isDisabled: false };
}

/** The id a directory scope points at — the AU or object in its last segment. */
export function scopeObjectId(scopeId: string): string {
  return scopeId.split("/").pop() ?? "";
}

function scopeOf(scopeId: string | undefined, reads: PathReads): RoleScope | undefined {
  if (scopeId === undefined) return undefined;
  const { level } = parseDirectoryScope(scopeId);
  if (level === "tenant") return { level, id: "/" };
  // An administrative unit, or "/{objectId}" — a role scoped to one object, e.g. one application.
  const id = scopeObjectId(scopeId);
  return { level, id, name: reads.objects.get(id)?.displayName ?? undefined };
}

/**
 * What a row key says about its path, without the row: the id of the object
 * it runs through, and whether it is eligible. Permission Watch keeps only
 * keys like that — this is how it tells which previous rows an unreadable
 * object or PIM could have hidden. Mirrors `rowKey` below; a key of another
 * shape reads as "could be hidden", so it is kept rather than dropped.
 */
export function rowKeyPath(key: string): { viaId: string | null; eligible: boolean; parsed: boolean } {
  const parts = key.split("|");
  if (parts.length !== 9) return { viaId: null, eligible: true, parsed: false };
  const via = parts[4];
  return {
    viaId: via ? via.slice(via.indexOf(":") + 1) : null,
    eligible: parts[5] === "e" || parts[6] === "ve",
    parsed: true,
  };
}

function rowKey(r: Omit<PermissionCheckRow, "key">): string {
  const behalf = r.onBehalfOf?.kind === "user" ? r.onBehalfOf.id : (r.onBehalfOf?.kind ?? "");
  return [
    r.holder.id,
    r.rightType,
    r.right,
    r.relation,
    r.via ? ownersKey(r.via.kind, r.via.id) : "",
    r.eligible ? "e" : "",
    r.viaEligible ? "ve" : "",
    behalf,
    r.scope?.id ?? "",
  ].join("|");
}

/**
 * Every row: the direct holdings plus the paths through them.
 *
 * `unreadable` lists every object whose members, owners or PIM for Groups
 * eligibility could not be read — rows through them may be missing, and the
 * page must say so rather than show the object as having none.
 */
export function buildRows(
  holdings: readonly DirectHolding[],
  reads: PathReads,
): { rows: PermissionCheckRow[]; unreadable: PathObject[] } {
  const rows = new Map<string, PermissionCheckRow>();
  const unreadable = new Map<string, PathObject>();
  const push = (row: Omit<PermissionCheckRow, "key">) => {
    const key = rowKey(row);
    if (!rows.has(key)) rows.set(key, { key, ...row });
  };
  const markUnreadable = (via: PathObject) => unreadable.set(ownersKey(via.kind, via.id), via);

  for (const h of holdings) {
    const object = reads.objects.get(h.principalId);
    const holder = object ? toHolder(object) : unresolvedHolder(h.principalId, h.fallbackName);
    const right = {
      right: h.right,
      rightType: h.rightType,
      scope: scopeOf(h.scopeId, reads),
      tier: h.tier,
    };

    let onBehalfOf: OnBehalfOf | undefined;
    if (h.relation === "adminConsent") onBehalfOf = { kind: "allUsers" };
    else if (h.relation === "userConsent" && h.consentUserId) {
      const user = reads.objects.get(h.consentUserId);
      onBehalfOf = {
        kind: "user",
        id: h.consentUserId,
        displayName: user?.displayName ?? undefined,
        userPrincipalName: user?.userPrincipalName ?? undefined,
      };
    }

    push({ ...right, holder, relation: h.relation, eligible: h.eligible, viaEligible: false, onBehalfOf });

    // Owners control the holder, so they reach the same right. Consent rows
    // carry no onBehalfOf here: one owner row per right, not one per user.
    const ownerRows = (via: PathObject, owners: readonly DirectoryObjectInfo[] | null | undefined) => {
      if (owners === undefined) return;
      if (owners === null) return markUnreadable(via);
      for (const owner of owners) {
        push({ ...right, holder: toHolder(owner), relation: "owner", via, eligible: false, viaEligible: h.eligible });
      }
    };

    if (holder.kind === "group") {
      const group: PathObject = { id: holder.id, displayName: holder.displayName, kind: "group" };

      const members = reads.members.get(holder.id);
      if (members === null) markUnreadable(group);
      for (const member of members ?? []) {
        const memberHolder = toHolder(member);
        // App roles reach direct user members only; a role-assignable group
        // holds users and service principals, never groups.
        const reaches =
          h.rightType === "role"
            ? memberHolder.kind === "user" || memberHolder.kind === "servicePrincipal" || memberHolder.kind === "managedIdentity"
            : memberHolder.kind === "user";
        if (!reaches) continue;
        push({ ...right, holder: memberHolder, relation: "member", via: group, eligible: false, viaEligible: h.eligible });
      }

      ownerRows(group, reads.owners.get(ownersKey("group", holder.id)));

      const eligibility = reads.groupEligibility.get(holder.id);
      if (eligibility === null) markUnreadable(group);
      for (const e of eligibility ?? []) {
        const principal = e.principal ?? reads.objects.get(e.principalId);
        const eligibleHolder = principal ? toHolder(principal) : unresolvedHolder(e.principalId);
        push({
          ...right,
          holder: eligibleHolder,
          relation: e.accessId === "owner" ? "owner" : "member",
          via: group,
          eligible: true,
          viaEligible: h.eligible,
        });
      }
    }

    // A managed identity has no owners: Azure owns its lifecycle.
    if (holder.kind === "servicePrincipal") {
      const sp: PathObject = { id: holder.id, displayName: holder.displayName, kind: "servicePrincipal" };
      ownerRows(sp, reads.owners.get(ownersKey("servicePrincipal", holder.id)));
      const appId = object?.appId;
      if (appId) {
        const app: PathObject = { id: appId, displayName: holder.displayName, kind: "application" };
        ownerRows(app, reads.owners.get(ownersKey("application", appId)));
      }
    }
  }

  return { rows: [...rows.values()], unreadable: [...unreadable.values()] };
}

// ── Labels (shared by the table and the CSV) ─────────────────────────────

export const RIGHT_TYPE_LABEL: Record<RightType, string> = {
  application: "Application permission",
  appRole: "App role",
  delegated: "Delegated permission",
  role: "Entra role",
};

export const HOLDER_KIND_LABEL: Record<HolderKind, string> = {
  user: "User",
  group: "Group",
  servicePrincipal: "Application",
  managedIdentity: "Managed identity",
  unknown: "Unknown",
};

const VIA_KIND_LABEL: Record<PathObject["kind"], string> = {
  group: "group",
  application: "application",
  servicePrincipal: "service principal",
};

/** The path in plain words, e.g. "Eligible member of eligible group X". */
export function pathLabel(row: Pick<PermissionCheckRow, "relation" | "via" | "eligible" | "viaEligible">): string {
  switch (row.relation) {
    case "direct":
      return row.eligible ? "Direct, PIM eligible" : "Direct";
    case "adminConsent":
      return "Admin consent";
    case "userConsent":
      return "User consent";
    case "member":
    case "owner": {
      const relation = row.eligible ? `Eligible ${row.relation}` : row.relation === "member" ? "Member" : "Owner";
      const via = row.via
        ? `${row.viaEligible ? "eligible " : ""}${VIA_KIND_LABEL[row.via.kind]} ${row.via.displayName}`
        : "(unknown)";
      return `${relation} of ${via}`;
    }
  }
}

/**
 * One sentence on HOW a path reaches the right — the tooltip of the Path cell,
 * or null for a plain direct assignment, which needs none.
 *
 * Owner rows matter most: the owner does not hold the right, but can take it,
 * and without this an owner listed next to a permission reads like an error.
 */
export function pathExplanation(
  row: Pick<PermissionCheckRow, "relation" | "via" | "eligible" | "viaEligible" | "rightType">,
): string | null {
  const what = row.rightType === "role" ? "the role" : row.rightType === "appRole" ? "the app role" : "this permission";
  switch (row.relation) {
    case "direct":
      return row.eligible ? `Eligible in PIM: holds ${what} once they activate it.` : null;
    case "adminConsent":
      return "An admin consented for everyone: the app may act as any user in the tenant — never beyond that user's own rights.";
    case "userConsent":
      return "This user consented: the app may act as them — never beyond their own rights.";
    case "member":
      if (row.eligible) return `Eligible member in PIM for Groups: can activate membership of this group, and with it ${what}.`;
      return row.viaEligible
        ? `Member of a group that is eligible for ${what}: can activate it through the group in PIM.`
        : `Holds ${what} as a member of this group.`;
    case "owner": {
      if (row.via?.kind === "group") {
        const who = row.eligible ? "After activating ownership in PIM, owners" : "Owners";
        const then = row.viaEligible ? `can then activate ${what} in PIM` : `then hold ${what}`;
        return `${who} can add members to this group, who ${then}.`;
      }
      if (row.rightType === "delegated")
        return "Owners can sign users in through this app and act for them without a consent prompt — within each user's own rights.";
      const pim = row.viaEligible ? " once it is activated in PIM" : "";
      return `Owners can add a secret to this app and sign in as it — using ${what} with no user involved${pim}.`;
    }
  }
}

/** Who a delegated row acts for, or "" for rows that are not delegated consent. */
export function onBehalfOfLabel(onBehalfOf: OnBehalfOf | undefined): string {
  if (!onBehalfOf) return "";
  if (onBehalfOf.kind === "allUsers") return "All users";
  return onBehalfOf.displayName ?? onBehalfOf.userPrincipalName ?? onBehalfOf.id;
}

/** Where a role row applies, or "" for rows that are not roles. */
export function scopeLabel(scope: RoleScope | undefined): string {
  if (!scope) return "";
  if (scope.level === "tenant") return "Tenant";
  if (scope.level === "administrativeUnit") return `Admin unit: ${scope.name ?? scope.id}`;
  return scope.name ?? scope.id;
}
