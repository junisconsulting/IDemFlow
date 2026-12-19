/**
 * T0 Protection — the reads (impure). Read-only: nothing here writes to the tenant.
 *
 * Every source is read on its own and caught on its own (decision 33): a failure becomes
 * that source's `Read` with its reason, and the rules in `t0Protection.ts` turn it into
 * "unknown", never "unprotected". Tenant-wide list reads wherever Graph has one; the few
 * per-object reads go through `$batch` (v1.0), or a bounded fan-out where they must be beta, and
 * are bounded by what is actually listed.
 */

import {
  CA_READ_SCOPES,
  DIRECTORY_ROLE_READ_SCOPES,
  GROUP_READ_SCOPES,
  PERMISSION_CHECK_READ_SCOPES,
  PIM_GROUP_READ_SCOPES,
  PIM_READ_SCOPES,
} from "@/config/authConfig";
import { isMicrosoftOwned } from "@/lib/apps/microsoftTenant";
import { runPool } from "@/lib/concurrency/runPool";
import { GraphApiError, getErrorMessage, isPremiumLicenseError } from "@/lib/errors";
import {
  AZURE_MANAGEMENT_GROUP_QUERY,
  AZURE_SUBSCRIPTION_QUERY,
  type ArgManagementGroupRow,
  type ArgSubscriptionRow,
  type ResourceGraphRunner,
} from "@/lib/graph/armScope";
import { graphBatch, type BatchResult } from "@/lib/graph/graphBatch";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { GROUP_NAME_PREFIX_FULL } from "@/lib/naming";
import { AZURE_ROLES_THAT_CONTROL_OR_TAKE_OVER, MICROSOFT_GRAPH_APP_ID, entraRoleEntry } from "@/lib/tiering/roleTiering";
import {
  azureCountedReach,
  reachesSeveralSubscriptions,
  type AzurePreconditionFacts,
  type AzureReachGrant,
  type OwnersByObject,
} from "@/lib/tiering/takeoverPreconditions";
import {
  azureCountedRows,
  isServicePrincipal,
  isUser,
  graphPermissionHolders,
  type ActiveInstance,
  type AppRegistration,
  type AzureGroupGrant,
  type AzureRoleRow,
  type DirectoryFacts,
  type DirectoryPrincipal,
  type GraphPermissionGrant,
  type GraphPermissionHolder,
  type GroupEligibility,
  type GroupLookup,
  type GroupRef,
  type HdpKind,
  type ProtectionGroup,
  type Read,
  type RoleGrant,
} from "@/lib/tiering/t0Protection";
import type { CaPolicy } from "@/types/conditionalAccess";
import type { GraphErrorResponse, GraphPagedResponse } from "@/types/graph";

/** Role, member, owner, application and service principal reads. */
const SCOPES = PERMISSION_CHECK_READ_SCOPES;
const EVENTUAL = { ConsistencyLevel: "eventual" };
const HDP_KINDS: readonly HdpKind[] = ["users", "groups", "applications", "servicePrincipals"];
/** Parallel beta reads, as Permission Check runs them; each still draws from the tenant's shared budget. */
const BETA_CONCURRENCY = 4;
/** `onPremisesSyncEnabled`: Hard Deletion Protection does not apply to synced groups (decision 74). */
const GROUP_SELECT = "id,displayName,isAssignableToRole,groupTypes,onPremisesSyncEnabled";

const CA_POLICIES_URL = "/identity/conditionalAccess/policies?$top=999";
/** Decision 26 c: every group carrying the convention's fixed prefix; the convention itself is applied in the browser. */
const PREFIX_GROUPS_URL = `/groups?$filter=startsWith(displayName,'${GROUP_NAME_PREFIX_FULL}')&$count=true&$select=${GROUP_SELECT}&$top=999`;
/** Every active role assignment, permanent and activated alike; the instances below tell them apart. */
const ACTIVE_ROLES_URL = "/roleManagement/directory/roleAssignments?$expand=principal";
const ACTIVE_INSTANCES_URL = "/roleManagement/directory/roleAssignmentScheduleInstances";
const ELIGIBLE_ROLES_URL = "/roleManagement/directory/roleEligibilityScheduleInstances?$expand=principal";
const GRAPH_SERVICE_PRINCIPAL_URL = `/servicePrincipals?$filter=appId eq '${MICROSOFT_GRAPH_APP_ID}'&$select=id&$top=1`;

/** One user's sync state (decision 74): `$expand=principal` does not project it. */
function userSyncUrl(id: string): string {
  return `/users/${id}?$select=id,onPremisesSyncEnabled`;
}

/** One group with what the rules need. */
function groupUrl(id: string): string {
  return `/groups/${id}?$select=${GROUP_SELECT}`;
}

/**
 * The members or owners of a group, with each account's sync state: Hard Deletion Protection does
 * not apply to synced users (decision 74). Relative, prefixed with the beta base (decisions 91, 96:
 * v1.0 omits service principals).
 */
function membershipUrl(groupId: string, relation: "members" | "owners"): string {
  return `/groups/${groupId}/${relation}?$select=id,displayName,userPrincipalName,onPremisesSyncEnabled&$top=999`;
}

/**
 * Decision 87: the groups one user is a direct member of, or owns. The cast keeps directory roles,
 * administrative units and owned apps out; role-assignable ones are picked in the browser, so no
 * advanced query is needed. Role-assignable groups cannot be nested, so direct membership is all.
 */
function userGroupsUrl(userId: string, relation: "memberOf" | "ownedObjects"): string {
  return `/users/${userId}/${relation}/microsoft.graph.group?$select=id,displayName,isAssignableToRole&$top=999`;
}

/** PIM for Groups eligibilities of one group (Graph requires the groupId filter). */
function groupEligibilityUrl(groupId: string): string {
  return `/identityGovernance/privilegedAccess/group/eligibilitySchedules?$filter=groupId eq '${groupId}'&$expand=principal`;
}

/** Decision 31: the ids of one kind with Hard Deletion Protection (beta, preview property). */
function hardDeletionUrl(betaBase: string, kind: HdpKind): string {
  return `${betaBase}/${kind}?$filter=isHardDeleteProtectionEnabled eq true&$select=id&$top=999`;
}

/**
 * Decision 56: role assignments of groups at management groups, from Azure Resource Graph.
 * The filter on Azure rights that control access or take over an identity runs in the browser (`azureCountedRows`).
 */
const MANAGEMENT_GROUP_ROLES_QUERY = `authorizationresources
| where type =~ 'microsoft.authorization/roleassignments'
| extend scope = tostring(properties.scope), principalType = tostring(properties.principalType)
| where principalType =~ 'Group' and scope startswith '/providers/Microsoft.Management/managementGroups/'
| project principalId = tostring(properties.principalId),
    roleDefGuid = tolower(tostring(split(tostring(properties.roleDefinitionId), '/')[-1])),
    scope`;

/**
 * ADR 0014: where each group holds an Azure role that controls access or takes over an identity, for the takeover preconditions. A
 * query of its own, so that a refusal here never takes the table's rows with it. The tier
 * filter runs in the query, by role definition id from the tier data, and everything below a
 * subscription collapses into one row per group, role and subscription (`…/below`): a tenant
 * holds far more assignments at resource groups than anyone lists here.
 */
const GROUP_TIER0_REACH_QUERY = `authorizationresources
| where type =~ 'microsoft.authorization/roleassignments'
| extend scope = tostring(properties.scope), principalType = tostring(properties.principalType),
    roleDefGuid = tolower(tostring(split(tostring(properties.roleDefinitionId), '/')[-1]))
| where principalType =~ 'Group' and roleDefGuid in (${AZURE_ROLES_THAT_CONTROL_OR_TAKE_OVER
  .map((r) => `'${r.id.toLowerCase()}'`)
  .join(", ")})
| where scope startswith '/providers/Microsoft.Management/managementGroups/' or scope startswith '/subscriptions/'
| extend parts = split(scope, '/')
| extend reach = iff(scope startswith '/providers/' or array_length(parts) == 3, scope, strcat('/subscriptions/', tostring(parts[2]), '/below'))
| project principalId = tostring(properties.principalId), roleDefGuid, scope = reach
| distinct principalId, roleDefGuid, scope`;

/** Graph's ceiling for one getByIds request. */
const GET_BY_IDS_MAX = 1000;

/** The owners of a service principal or an app registration: users, with what names them. */
function ownersUrl(collection: "servicePrincipals" | "applications", id: string): string {
  return `/${collection}/${id}/owners?$select=id,displayName,userPrincipalName&$top=999`;
}

/**
 * Run one source's read; a failure becomes its reason. A missing P2 licence is marked as such,
 * and so is a silent-only ARM read that needs an interactive sign-in (arm.ts `silentOnly`).
 */
/** The names of administrative units by id; an id whose read failed is left out. Shared with Role Assignments. */
export async function readAuNames(graphFetch: GraphFetchFn, auIds: string[]): Promise<Map<string, string>> {
  const results = await graphBatch(
    graphFetch,
    auIds.map((id) => ({ id, url: `/directory/administrativeUnits/${id}?$select=id,displayName` })),
    DIRECTORY_ROLE_READ_SCOPES,
  );
  return new Map(
    auIds.flatMap((id) => {
      const name = (results.get(id)?.body as { displayName?: string } | undefined)?.displayName;
      return results.get(id)?.status === 200 && name ? [[id, name] as const] : [];
    }),
  );
}

/** MSAL's InteractionRequiredAuthError, by name: importing MSAL's class would pull the browser library into the backend bundle. */
function isInteractionRequired(err: unknown): boolean {
  return err instanceof Error && err.name === "InteractionRequiredAuthError";
}

export async function read<T>(load: () => Promise<T>, reasonOf: (err: unknown) => string = getErrorMessage): Promise<Read<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (err) {
    return {
      ok: false,
      reason: reasonOf(err),
      ...(isPremiumLicenseError(err) ? { unlicensed: true } : {}),
      ...(isInteractionRequired(err) ? { signInRequired: true } : {}),
    };
  }
}

/** A batch sub-response that is not a 200, as the error Graph would have thrown. */
function batchError(res: BatchResult | undefined): GraphApiError {
  return new GraphApiError(res?.status ?? 0, (res?.body as GraphErrorResponse | null | undefined) ?? null);
}

/** Distinct values, in order. */
function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** The ids of the principals of one kind (`is`) among what a per-group read returned. */
function idsIn<T>(
  read: Read<ReadonlyMap<string, T[] | string>>,
  principal: (item: T) => DirectoryPrincipal | null | undefined,
  is: (p: DirectoryPrincipal | null | undefined) => boolean,
): string[] {
  if (!read.ok) return [];
  return [...read.value.values()].flatMap((items) =>
    typeof items === "string"
      ? []
      : items.flatMap((item) => {
          const p = principal(item);
          return p && is(p) ? [p.id] : [];
        }),
  );
}

/**
 * One collection per object through `$batch`, nextLinks followed only where an object has
 * more than one page. A 404 (the object was deleted meanwhile) reads as empty; any other
 * failure is kept as its reason. A missing licence on any object is thrown, so the whole read
 * says "unlicensed" (decision 34).
 */
async function readPerObject<T>(
  graphFetch: GraphFetchFn,
  ids: readonly string[],
  url: (id: string) => string,
  scopes: string[],
): Promise<Map<string, T[] | string>> {
  const results = await graphBatch(graphFetch, ids.map((id) => ({ id, url: url(id) })), scopes);
  const out = new Map<string, T[] | string>();
  await Promise.all(
    ids.map(async (id) => {
      const res = results.get(id);
      if (res?.status === 404) {
        out.set(id, []);
        return;
      }
      if (res?.status !== 200) {
        const err = batchError(res);
        if (isPremiumLicenseError(err)) throw err;
        out.set(id, getErrorMessage(err));
        return;
      }
      const page = res.body as GraphPagedResponse<T>;
      const next = page["@odata.nextLink"];
      try {
        out.set(id, next ? [...page.value, ...(await fetchAllPages<T>(graphFetch, next, scopes))] : page.value);
      } catch (err) {
        out.set(id, getErrorMessage(err));
      }
    }),
  );
  return out;
}

/**
 * Decisions 91, 96: the members or owners of each group, read on beta, since v1.0 omits service
 * principals. Beta reads cannot go through `$batch` (v1.0 only), so they fan out, bounded, like
 * Permission Check's. A 404 (the group was deleted meanwhile) reads as empty; any other failure is
 * kept as its reason.
 */
async function readMembershipOnBeta(
  graphFetch: GraphFetchFn,
  betaBase: string,
  groupIds: readonly string[],
  relation: "members" | "owners",
): Promise<Map<string, DirectoryPrincipal[] | string>> {
  const out = new Map<string, DirectoryPrincipal[] | string>();
  await runPool(groupIds, BETA_CONCURRENCY, async (id) => {
    try {
      out.set(id, await fetchAllPages<DirectoryPrincipal>(graphFetch, `${betaBase}${membershipUrl(id, relation)}`, SCOPES));
    } catch (err) {
      out.set(id, err instanceof GraphApiError && err.status === 404 ? [] : getErrorMessage(err));
    }
  });
  return out;
}

/** Groups by id through `$batch`. A deleted group (404) is left out; any other failure keeps its reason. */
async function readGroupsById(graphFetch: GraphFetchFn, ids: readonly string[]): Promise<Map<string, GroupLookup>> {
  const results = await graphBatch(graphFetch, ids.map((id) => ({ id, url: groupUrl(id) })), GROUP_READ_SCOPES);
  const groups = new Map<string, GroupLookup>();
  for (const id of ids) {
    const res = results.get(id);
    if (res?.status === 200) groups.set(id, res.body as ProtectionGroup);
    else if (res?.status !== 404) groups.set(id, { id, unreadable: getErrorMessage(batchError(res)) });
  }
  return groups;
}

/**
 * Whether each of these users is synced from on-premises. Batched per user rather than one
 * tenant-wide filter: in a hybrid tenant nearly every user is synced. A sub-request that
 * fails leaves its user out: the page judges it like a cloud-only account, never "not
 * applicable", and the Hard Deletion Protection job skips it (spec hard-deletion-protection-job, decision 27).
 */
async function readUserSync(graphFetch: GraphFetchFn, ids: readonly string[]): Promise<ReadonlyMap<string, boolean>> {
  const results = await graphBatch(graphFetch, ids.map((id) => ({ id, url: userSyncUrl(id) })), SCOPES);
  return new Map(
    ids.flatMap((id) => {
      const res = results.get(id);
      return res?.status === 200 ? [[id, (res.body as { onPremisesSyncEnabled?: boolean | null }).onPremisesSyncEnabled === true] as const] : [];
    }),
  );
}

/**
 * Decisions 26 e, 91: each service principal's name and its app registration in this tenant.
 * `/applications(appId=…)` answering 404 means the app is registered in another tenant (or is
 * Microsoft's), and a managed identity has none: no app registration to protect. Every id gets
 * an entry. Beside them, whether Microsoft owns each service principal (spec hard-deletion-protection-job,
 * decision 36), from the same read; one whose read failed is absent, so its ownership stays unknown (decision 38).
 */
async function readAppRegistrations(
  graphFetch: GraphFetchFn,
  ids: readonly string[],
): Promise<{ applications: Map<string, AppRegistration>; microsoftOwned: Map<string, boolean> }> {
  const spResults = await graphBatch(
    graphFetch,
    ids.map((id) => ({ id, url: `/servicePrincipals/${id}?$select=id,appId,displayName,servicePrincipalType,appOwnerOrganizationId` })),
    SCOPES,
  );
  const sps = new Map(
    ids.flatMap((id) => {
      const res = spResults.get(id);
      return res?.status === 200
        ? [[id, res.body as { appId?: string; displayName?: string; servicePrincipalType?: string; appOwnerOrganizationId?: string | null }] as const]
        : [];
    }),
  );
  const microsoftOwned = new Map([...sps].map(([id, sp]) => [id, isMicrosoftOwned(sp.appOwnerOrganizationId)]));
  // A managed identity has no app registration.
  const withApp = [...sps].filter(([, sp]) => sp.appId && sp.servicePrincipalType !== "ManagedIdentity");
  const apps = await graphBatch(
    graphFetch,
    withApp.map(([id, sp]) => ({ id, url: `/applications(appId='${sp.appId}')?$select=id,displayName` })),
    SCOPES,
  );

  const applications = new Map(
    ids.map((id) => {
      const sp = sps.get(id);
      const app = apps.get(id);
      let application: AppRegistration = null;
      if (!sp) application = { unreadable: getErrorMessage(batchError(spResults.get(id))) };
      else if (app?.status === 200) application = app.body as { id: string; displayName: string };
      else if (app && app.status !== 404) application = { unreadable: getErrorMessage(batchError(app)) };
      return [id, application] as const;
    }),
  );
  return { applications, microsoftOwned };
}

/**
 * The owners of every listed service principal and of its app registration here, by object id
 * (v1.0, batched, as Permission Check reads them). A managed identity has no owners, and an
 * app registered in another tenant has no registration to read owners of.
 */
async function readAppOwners(
  graphFetch: GraphFetchFn,
  servicePrincipalIds: readonly string[],
  registrations: Read<ReadonlyMap<string, AppRegistration>>,
): Promise<OwnersByObject> {
  const applicationIds = registrations.ok
    ? servicePrincipalIds.flatMap((id) => {
        const app = registrations.value.get(id);
        return app && "id" in app ? [app.id] : [];
      })
    : [];
  const [ofServicePrincipals, ofApplications] = await Promise.all([
    readPerObject<DirectoryPrincipal>(graphFetch, servicePrincipalIds, (id) => ownersUrl("servicePrincipals", id), SCOPES),
    readPerObject<DirectoryPrincipal>(graphFetch, applicationIds, (id) => ownersUrl("applications", id), SCOPES),
  ]);
  return new Map([...ofServicePrincipals, ...ofApplications]);
}

/**
 * Decision 26 e: Microsoft Graph's service principal, every app role assignment on it, and
 * the T0 and T1 ones (spec hard-deletion-protection-job, decision 35). `appRoleId` cannot be
 * filtered by Graph, so the selection happens here, in one pass; the holders' app registrations
 * are read with every other listed service principal's.
 */
async function readGraphPermissionHolders(graphFetch: GraphFetchFn): Promise<GraphPermissionHolder[]> {
  const res = await graphFetch(GRAPH_SERVICE_PRINCIPAL_URL, { scopes: SCOPES });
  const graphSp = ((await res.json()) as GraphPagedResponse<{ id: string }>).value[0];
  // No Microsoft Graph service principal: nothing here can hold its permissions.
  if (!graphSp) return [];
  const grants = await fetchAllPages<GraphPermissionGrant>(
    graphFetch,
    `/servicePrincipals/${graphSp.id}/appRoleAssignedTo?$select=appRoleId,principalId,principalType,principalDisplayName&$top=999`,
    SCOPES,
  );
  return graphPermissionHolders(grants);
}

/**
 * Read every Microsoft Graph fact T0 Protection needs. Never rejects: each source carries its
 * own outcome. `betaBase` is the tenant's cloud's Graph beta URL (Hard Deletion Protection is
 * beta-only).
 */
export async function readDirectoryFacts(graphFetch: GraphFetchFn, betaBase: string): Promise<DirectoryFacts> {
  const [caPolicies, prefixGroups, activeRoles, activeInstances, eligibleRoles, graphPermissions, ...hdp] = await Promise.all([
    read(() => fetchAllPages<CaPolicy>(graphFetch, CA_POLICIES_URL, CA_READ_SCOPES), caReason),
    read(() => fetchAllPages<ProtectionGroup>(graphFetch, PREFIX_GROUPS_URL, GROUP_READ_SCOPES, EVENTUAL)),
    read(() => fetchAllPages<RoleGrant>(graphFetch, ACTIVE_ROLES_URL, SCOPES)),
    read(() => fetchAllPages<ActiveInstance>(graphFetch, ACTIVE_INSTANCES_URL, PIM_READ_SCOPES)),
    read(() => fetchAllPages<RoleGrant>(graphFetch, ELIGIBLE_ROLES_URL, PIM_READ_SCOPES)),
    read(() => readGraphPermissionHolders(graphFetch)),
    ...HDP_KINDS.map((kind) =>
      read(async (): Promise<ReadonlySet<string>> => {
        const objects = await fetchAllPages<{ id: string }>(graphFetch, hardDeletionUrl(betaBase, kind), SCOPES);
        return new Set(objects.map((o) => o.id));
      }),
    ),
  ]);

  // Second round: what the first one names. Tier-independent, so the rules see every group
  // that holds a role.
  const grants = [...(activeRoles.ok ? activeRoles.value : []), ...(eligibleRoles.ok ? eligibleRoles.value : [])].filter(
    (g) => g.memberType !== "Group",
  );
  const holdingGroupIds = unique(grants.filter((g) => g.principal?.["@odata.type"]?.endsWith(".group")).map((g) => g.principalId));
  const auIds = unique(grants.flatMap((g) => g.directoryScopeId?.match(/^\/administrativeUnits\/(.+)$/)?.[1] ?? []));
  const caGroupIds = caPolicies.ok
    ? unique(caPolicies.value.flatMap((p) => [...(p.conditions.users?.includeGroups ?? []), ...(p.conditions.users?.excludeGroups ?? [])]))
    : [];

  const [caGroups, members, owners, holdingEligibility, scopeNames] = await Promise.all([
    read(() => readGroupsById(graphFetch, caGroupIds)),
    read(() => readMembershipOnBeta(graphFetch, betaBase, holdingGroupIds, "members")),
    read(() => readMembershipOnBeta(graphFetch, betaBase, holdingGroupIds, "owners")),
    read(() => readPerObject<GroupEligibility>(graphFetch, holdingGroupIds, groupEligibilityUrl, PIM_GROUP_READ_SCOPES)),
    // Names only label "Listed because"; an unread one says "an administrative unit".
    readAuNames(graphFetch, auIds).catch(() => new Map<string, string>()),
  ]);

  let groupEligibility = holdingEligibility;

  // Third round, per service principal holding a role or a T0 or T1 Graph permission: its app registration
  // (decisions 91, 96).
  const servicePrincipalIds = unique([
    ...(graphPermissions.ok ? graphPermissions.value.map((sp) => sp.id) : []),
    ...grants.filter((g) => isServicePrincipal(g.principal)).map((g) => g.principalId),
    ...idsIn(members, (u) => u, isServicePrincipal),
    ...idsIn(owners, (u) => u, isServicePrincipal),
  ]);
  const registrationsRead = await read(() => readAppRegistrations(graphFetch, servicePrincipalIds));
  const servicePrincipalApps: Read<ReadonlyMap<string, AppRegistration>> = registrationsRead.ok
    ? { ok: true, value: registrationsRead.value.applications }
    : registrationsRead;
  const microsoftServicePrincipals: ReadonlyMap<string, boolean> = registrationsRead.ok ? registrationsRead.value.microsoftOwned : new Map();

  // Then the owners of the ones the rules can list as T0 (ADR 0012: an unprotected owner of a
  // T0 application is a takeover precondition): a T0 Graph permission, a T0 role held directly,
  // or membership or ownership of a group that holds one. Owners of anything else are not read.
  // A custom role counts here whatever its verdict: the verdicts are read apart and may change without this read (ADR 0025).
  const t0Grants = grants.filter((g) => {
    const builtIn = entraRoleEntry(g.roleDefinitionId);
    return !builtIn || builtIn.tier === "t0";
  });
  const t0GroupIds = t0Grants.filter((g) => g.principal?.["@odata.type"]?.endsWith(".group")).map((g) => g.principalId);
  const inT0Groups = (read: Read<ReadonlyMap<string, DirectoryPrincipal[] | string>>): string[] =>
    read.ok
      ? t0GroupIds.flatMap((id) => {
          const list = read.value.get(id);
          return Array.isArray(list) ? list.filter(isServicePrincipal).map((sp) => sp.id) : [];
        })
      : [];
  const t0ServicePrincipalIds = unique([
    ...(graphPermissions.ok ? graphPermissions.value.filter((sp) => sp.tier === "t0").map((sp) => sp.id) : []),
    ...t0Grants.filter((g) => isServicePrincipal(g.principal)).map((g) => g.principalId),
    ...inT0Groups(members),
    ...inT0Groups(owners),
  ]);
  const appOwners = await read(() => readAppOwners(graphFetch, t0ServicePrincipalIds, servicePrincipalApps));

  // Fourth round, per user the rules may list or judge: its role-assignable groups (decision 87).
  // The owners of listed applications are judged by the same rule; the sync state (decision 74)
  // matters only for the accounts the table lists.
  const roleUserIds = unique([
    ...grants.filter((g) => isUser(g.principal)).map((g) => g.principalId),
    ...idsIn(members, (u) => u, isUser),
    ...idsIn(owners, (u) => u, isUser),
    ...idsIn(holdingEligibility, (e) => e.principal, isUser),
  ]);
  const userIds = unique([...roleUserIds, ...idsIn(appOwners, (u) => u, isUser)]);
  const [memberOf, ownedObjects, roleUserSync] = await Promise.all([
    read(() => readPerObject<GroupRef>(graphFetch, userIds, (id) => userGroupsUrl(id, "memberOf"), SCOPES)),
    read(() => readPerObject<GroupRef>(graphFetch, userIds, (id) => userGroupsUrl(id, "ownedObjects"), SCOPES)),
    read(() => readUserSync(graphFetch, roleUserIds)),
  ]);

  // Fifth round (decision 86): PIM for Groups eligibility of the role-assignable groups those
  // users are in that hold no role, such as the protection group: an activation there is
  // membership only while it lasts. A failed read marks each of those groups unknown.
  const extraGroupIds = unique(
    [memberOf, ownedObjects].flatMap((r) =>
      r.ok ? [...r.value.values()].flatMap((gs) => (typeof gs === "string" ? [] : gs.filter((g) => g.isAssignableToRole === true).map((g) => g.id))) : [],
    ),
  ).filter((id) => !holdingGroupIds.includes(id));
  if (groupEligibility.ok && extraGroupIds.length > 0) {
    const extra = await read(() => readPerObject<GroupEligibility>(graphFetch, extraGroupIds, groupEligibilityUrl, PIM_GROUP_READ_SCOPES));
    const merged = new Map(groupEligibility.value);
    for (const id of extraGroupIds) merged.set(id, extra.ok ? (extra.value.get(id) ?? []) : extra.reason);
    groupEligibility = { ok: true, value: merged };
  }

  return {
    caPolicies,
    caGroups,
    prefixGroups,
    activeRoles,
    activeInstances,
    eligibleRoles,
    members,
    owners,
    groupEligibility,
    memberOf,
    ownedObjects,
    scopeNames,
    graphPermissions,
    servicePrincipalApps,
    microsoftServicePrincipals,
    appOwners,
    hdp: { users: hdp[0], groups: hdp[1], applications: hdp[2], servicePrincipals: hdp[3] },
    roleUserSync,
  };
}

/** Why Azure Resource Graph answered nothing usable, in plain words. */
function azureReason(err: unknown): string {
  if (isInteractionRequired(err))
    return "Azure needs you to sign in, which this page does not ask for: sign in on T0 Protection.";
  if (err instanceof GraphApiError && err.status === 403)
    return "No read access at the tenant root management group: the account reading it (yours on this page, the backend identity in the scheduled job) needs at least Reader there.";
  return `Azure Resource Graph could not be read: ${getErrorMessage(err)}`;
}

/**
 * Why the Conditional Access policies could not be read. Policy.Read.All is consented once Graph answers at all (a
 * missing consent fails at sign-in), so a 403 that is no licence refusal means the account lacks a role that may
 * read them: Microsoft's least-privileged list on "List policies" (conditionalaccessroot-list-policies).
 */
function caReason(err: unknown): string {
  if (err instanceof GraphApiError && err.status === 403 && !isPremiumLicenseError(err))
    return "Reading Conditional Access policies needs a directory role: Security Reader, Global Reader, Security Administrator, Conditional Access Administrator or Global Secure Access Administrator; if one is eligible for you in PIM, activate it first.";
  return getErrorMessage(err);
}

/** The groups among these ids that exist, 1000 per request; a deleted group or another object kind is absent. */
async function readExistingGroups(graphFetch: GraphFetchFn, ids: readonly string[]): Promise<Map<string, ProtectionGroup>> {
  const groups = new Map<string, ProtectionGroup>();
  for (let i = 0; i < ids.length; i += GET_BY_IDS_MAX) {
    const res = await graphFetch("/directoryObjects/getByIds", {
      method: "POST",
      // POST only because the id list is long: a read, safe to repeat.
      retryThrottled: true,
      scopes: GROUP_READ_SCOPES,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids.slice(i, i + GET_BY_IDS_MAX), types: ["group"] }),
    });
    for (const g of ((await res.json()) as { value?: ProtectionGroup[] }).value ?? []) groups.set(g.id, g);
  }
  return groups;
}

/** What the Azure reads yield: the T0 groups of the table, and the takeover preconditions with their own outcome. */
export interface AzureFacts {
  grants: AzureGroupGrant[];
  preconditions: Read<AzurePreconditionFacts>;
}

/**
 * ADR 0014: every group holding an Azure role that controls access or takes over an identity, sorted by how far its rights reach. One
 * Resource Graph query, then one bulk read of the groups: a role assignment outlives its group,
 * so only groups that still exist are kept.
 */
async function readAzurePreconditions(
  run: ResourceGraphRunner,
  rootMg: string,
  graphFetch: GraphFetchFn,
): Promise<AzurePreconditionFacts> {
  const reach = azureCountedReach(
    (await run(GROUP_TIER0_REACH_QUERY, rootMg, "AtScopeAndBelow")) as AzureRoleRow[],
  );
  if (reach.size === 0) return { reaching: [], others: [] };
  const reachingIds = [...reach].filter(([, r]) => reachesSeveralSubscriptions(r)).map(([id]) => id);
  const needsSubscriptionNames = reachingIds.some((id) => (reach.get(id)?.subscriptions.length ?? 0) > 0);
  const [groups, mgNames, subscriptionNames] = await Promise.all([
    readExistingGroups(graphFetch, [...reach.keys()]),
    // Names only label the rows; without them the id shows.
    reachingIds.length > 0
      ? (run(AZURE_MANAGEMENT_GROUP_QUERY, rootMg) as Promise<ArgManagementGroupRow[]>).catch(() => [])
      : [],
    needsSubscriptionNames
      ? (run(AZURE_SUBSCRIPTION_QUERY, rootMg) as Promise<ArgSubscriptionRow[]>).catch(() => [])
      : [],
  ]);
  const mgName = new Map(mgNames.map((m) => [m.mgId, m.displayName]));
  const subscriptionName = new Map(subscriptionNames.map((s) => [s.subscriptionId, s.name]));
  return {
    reaching: reachingIds.flatMap((id) => {
      const group = groups.get(id);
      const r = reach.get(id);
      if (!group || !r) return [];
      const grants: AzureReachGrant[] = [
        ...r.managementGroups.map((g) => ({
          roleDefinitionId: g.roleDefGuid,
          level: "managementGroup" as const,
          scopeId: g.id,
          scopeName: mgName.get(g.id.toLowerCase()),
        })),
        ...r.subscriptions.map((g) => ({
          roleDefinitionId: g.roleDefGuid,
          level: "subscription" as const,
          scopeId: g.id,
          scopeName: subscriptionName.get(g.id),
        })),
      ];
      return [{ group, grants }];
    }),
    others: [...reach.keys()].filter((id) => !reachingIds.includes(id)).flatMap((id) => groups.get(id) ?? []),
  };
}

/**
 * Decision 26 b: groups holding an Azure role that controls access or takes over an identity at a management group, the tenant
 * root included. One Resource Graph query at the tenant root management group (its id is the
 * tenant id) with `AtScopeAndBelow`; a refused query is unknown, never "no groups" (decision 69).
 * A principal that is no group (404) or a deleted one is left out. Beside it, with an outcome
 * of their own, the takeover preconditions (ADR 0014). `run` asks Resource Graph: from the
 * signed-in session in the browser, from an app-only token in the backend.
 */
export async function readAzureGrants(
  run: ResourceGraphRunner,
  rootMg: string,
  graphFetch: GraphFetchFn,
): Promise<Read<AzureFacts>> {
  return read(async () => {
    const [grants, preconditions] = await Promise.all([
      readManagementGroupGrants(run, rootMg, graphFetch),
      read(() => readAzurePreconditions(run, rootMg, graphFetch), azureReason),
    ]);
    return { grants, preconditions };
  }, azureReason);
}

/** The table's Azure rows (decision 26 b), as they were read before the preconditions existed. */
async function readManagementGroupGrants(
  run: ResourceGraphRunner,
  rootMg: string,
  graphFetch: GraphFetchFn,
): Promise<AzureGroupGrant[]> {
  const rows = azureCountedRows(
    (await run(MANAGEMENT_GROUP_ROLES_QUERY, rootMg, "AtScopeAndBelow")) as AzureRoleRow[],
  );
  if (rows.length === 0) return [];
  const [mgNames, groups] = await Promise.all([
    // Names only label "Listed because"; without them the id shows.
    (run(AZURE_MANAGEMENT_GROUP_QUERY, rootMg) as Promise<ArgManagementGroupRow[]>).catch(() => []),
    readGroupsById(graphFetch, unique(rows.map((r) => r.principalId))),
  ]);
  const nameOf = new Map(mgNames.map((m) => [m.mgId, m.displayName]));
  return rows.flatMap((r) => {
    const group = groups.get(r.principalId);
    return group
      ? [
          {
            group,
            roleDefinitionId: r.roleDefGuid,
            managementGroupId: r.managementGroupId,
            managementGroupName: nameOf.get(r.managementGroupId.toLowerCase()),
          },
        ]
      : [];
  });
}
