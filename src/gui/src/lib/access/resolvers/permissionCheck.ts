/**
 * Permission Check resolver — the Graph reads behind "who holds this right".
 *
 * IMPURE: takes a graphFetch and returns rows. The rules that decide what a
 * row says live in `lib/access/permissionCheck.ts` (pure, unit-tested).
 *
 * No tenant-wide sweep of applications or service principals is needed: Graph
 * keeps a reverse index for each question.
 *
 * - API permissions: `/servicePrincipals/{resource}/appRoleAssignedTo` lists
 *   every app role assignment ON that API, and `/oauth2PermissionGrants` can be
 *   filtered by `resourceId`. Neither can be filtered by permission —
 *   `appRoleId` is not filterable and a grant's `scope` is one string — so the
 *   selection is applied in the browser. That is why a run reads every
 *   delegated grant of the API, and why it shows a counter while it does.
 * - Entra roles: role assignments and PIM eligibilities filter by
 *   `roleDefinitionId`, one read per selected role.
 *
 * Group members and owners are read from BETA: on v1.0 both leave out service
 * principals, and a service principal in a role-assignable group holds the
 * group's role (root CLAUDE.md, Tenant & Platform Facts).
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { graphBatch } from "@/lib/graph/graphBatch";
import type { BatchRequest } from "@/lib/graph/graphBatch";
import { runPool } from "@/lib/concurrency/runPool";
import { GraphApiError } from "@/lib/errors";
import { isGuid } from "@/lib/guid";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import {
  PERMISSION_CHECK_READ_SCOPES,
  PIM_GROUP_READ_SCOPES,
  PIM_READ_SCOPES,
} from "@/config/authConfig";
import {
  apiHoldings,
  buildRows,
  dropActivations,
  dropGroupActivations,
  nextPimStatus,
  ownersKey,
  permissionOptions,
  roleHoldings,
  scopeObjectId,
  toHolder,
} from "@/lib/access/permissionCheck";
import type {
  DirectHolding,
  RawAssignmentInstance,
  RawGroupAssignmentInstance,
  DirectoryObjectInfo,
  RawAppRole,
  RawAppRoleAssignment,
  RawDelegatedGrant,
  RawGroupEligibility,
  RawPermissionScope,
  RawRoleAssignment,
  RawRoleEligibility,
} from "@/lib/access/permissionCheck";
import type { PimReadStatus } from "@/types/access";
import type { GraphPagedResponse } from "@/types/graph";
import type {
  ApiPermissionOption,
  PermissionCheckRequest,
  PermissionCheckResult,
  ResourceApi,
  RoleOption,
} from "@/types/permissionCheck";

const SCOPES = PERMISSION_CHECK_READ_SCOPES;

/**
 * PIM for Groups activations — read by Permission Watch only, in the backend,
 * where scopes are ignored. The SPA never runs `skipActivations`, so it never
 * requests this scope and needs no consent for it.
 */
const PIM_GROUP_ASSIGNMENT_SCOPES = ["PrivilegedAssignmentSchedule.Read.AzureADGroup"];

/** Fields every members/owners read selects — what `toHolder` needs. Exported for the integration suite. */
export const OBJECT_SELECT =
  "id,displayName,userPrincipalName,appId,servicePrincipalType,accountEnabled,appOwnerOrganizationId";

/** Parallel reads per stream; each still draws from the tenant's shared budget. */
const CONCURRENCY = 4;

/** Graph's ceiling for one getByIds request. */
const GET_BY_IDS_MAX = 1000;

/** Reports what the run is doing, for the page's loading line (UX rule 5). */
export type ProgressFn = (message: string) => void;

// ── Pickers ──────────────────────────────────────────────────────────────

/**
 * Read what one API publishes, by its client id. Returns null when the API has
 * no service principal in this tenant — then nobody here can hold its rights.
 */
export async function fetchApiCatalog(
  graphFetch: GraphFetchFn,
  appId: string,
): Promise<{ resource: ResourceApi; options: ApiPermissionOption[] } | null> {
  const response = await graphFetch(
    `/servicePrincipals?$filter=appId eq '${appId}'&$select=id,appId,displayName,appRoles,oauth2PermissionScopes&$top=1`,
    { scopes: SCOPES },
  );
  const data = (await response.json()) as {
    value: (ResourceApi & { appRoles?: RawAppRole[]; oauth2PermissionScopes?: RawPermissionScope[] })[];
  };
  const sp = data.value[0];
  if (!sp) return null;
  return {
    resource: { id: sp.id, appId: sp.appId, displayName: sp.displayName },
    options: permissionOptions(sp.appId, sp.appRoles, sp.oauth2PermissionScopes),
  };
}

/** Every directory role definition, built-in and custom, with its tier. */
export async function fetchRoleOptions(graphFetch: GraphFetchFn): Promise<RoleOption[]> {
  const definitions = await fetchAllPages<{
    id: string;
    displayName: string;
    isBuiltIn?: boolean;
    templateId?: string | null;
  }>(graphFetch, "/roleManagement/directory/roleDefinitions?$select=id,displayName,isBuiltIn,templateId", SCOPES);
  return definitions
    .map((d) => ({
      id: d.id,
      displayName: d.displayName,
      isBuiltIn: d.isBuiltIn ?? true,
      // The tier data matches by role template id; custom roles are unclassified.
      tier: entraRoleTier(d.templateId ?? d.id),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

// ── The run ──────────────────────────────────────────────────────────────

/** How a caller other than the page wants a run done. */
export interface RunOptions {
  /**
   * Leave out active role assignments that are PIM activations (Permission
   * Watch: an activation uses an eligibility, it grants nothing new). Costs
   * one more PIM read per role; a failed read counts as PIM unreadable.
   */
  skipActivations?: boolean;
}

/** Answer one Permission Check request. */
export async function runPermissionCheck(
  graphFetch: GraphFetchFn,
  betaBase: string,
  request: PermissionCheckRequest,
  onProgress: ProgressFn,
  options: RunOptions = {},
): Promise<PermissionCheckResult> {
  if (request.category === "apiPermissions") {
    const { resource, permissions } = request;

    let assignments: RawAppRoleAssignment[] = [];
    if (permissions.some((p) => p.appRoleIds.length > 0)) {
      onProgress("Reading app role assignments…");
      assignments = await fetchAllPages<RawAppRoleAssignment>(
        graphFetch,
        `/servicePrincipals/${resource.id}/appRoleAssignedTo?$select=id,appRoleId,principalId,principalType,principalDisplayName&$top=999`,
        SCOPES,
      );
    }

    let grants: RawDelegatedGrant[] = [];
    if (permissions.some((p) => p.hasDelegated)) {
      onProgress("Reading delegated grants…");
      grants = await fetchAllPages<RawDelegatedGrant>(
        graphFetch,
        `/oauth2PermissionGrants?$filter=resourceId eq '${resource.id}'&$top=999`,
        SCOPES,
        undefined,
        (n) => onProgress(`Reading delegated grants… ${n.toLocaleString()} read`),
      );
    }

    const holdings = apiHoldings(resource.appId, permissions, assignments, grants);
    const { rows, unreadable } = await resolvePaths(graphFetch, betaBase, holdings, false, onProgress);
    return { rows, pimStatus: null, unreadable };
  }

  const roleIds = request.roles.map((r) => r.id);

  onProgress("Reading role assignments…");
  const active: RawRoleAssignment[] = [];
  await runPool(roleIds, CONCURRENCY, async (id) => {
    active.push(
      ...(await fetchAllPages<RawRoleAssignment>(
        graphFetch,
        `/roleManagement/directory/roleAssignments?$filter=roleDefinitionId eq '${id}'`,
        SCOPES,
      )),
    );
  });

  // PIM is best-effort: a missing licence is a fact about the tenant, any other
  // failure a gap in this result — the page words the two differently. The
  // licence verdict wins, and ends the asking: it holds tenant-wide.
  onProgress("Reading PIM eligibility…");
  // Widened on purpose: the workers below reassign it, which TS cannot see.
  let pimStatus = "ok" as PimReadStatus;
  const eligible: RawRoleEligibility[] = [];
  await runPool(roleIds, CONCURRENCY, async (id) => {
    if (pimStatus === "unlicensed") return;
    try {
      eligible.push(
        ...(await fetchAllPages<RawRoleEligibility>(
          graphFetch,
          `/roleManagement/directory/roleEligibilityScheduleInstances?$filter=roleDefinitionId eq '${id}'`,
          PIM_READ_SCOPES,
        )),
      );
    } catch (err) {
      pimStatus = nextPimStatus(pimStatus, err);
    }
  });

  let counted = active;
  if (options.skipActivations && pimStatus !== "unlicensed") {
    onProgress("Reading PIM activations…");
    const instances: RawAssignmentInstance[] = [];
    let instancesRead = true;
    await runPool(roleIds, CONCURRENCY, async (id) => {
      try {
        instances.push(
          ...(await fetchAllPages<RawAssignmentInstance>(
            graphFetch,
            `/roleManagement/directory/roleAssignmentScheduleInstances?$filter=roleDefinitionId eq '${id}'&$select=roleAssignmentOriginId,assignmentType`,
            PIM_READ_SCOPES,
          )),
        );
      } catch (err) {
        instancesRead = false;
        pimStatus = nextPimStatus(pimStatus, err);
      }
    });
    // Without a complete read an activation cannot be told apart from an
    // assignment, so nothing is dropped and PIM is reported as a gap.
    if (instancesRead) counted = dropActivations(active, instances);
  }

  const holdings = roleHoldings(request.roles, counted, eligible);
  const { rows, unreadable } = await resolvePaths(
    graphFetch,
    betaBase,
    holdings,
    pimStatus !== "unlicensed",
    onProgress,
    options.skipActivations === true,
  );
  return { rows, pimStatus, unreadable };
}

// ── Paths ────────────────────────────────────────────────────────────────

/**
 * Resolve the holders, then read everything the paths through them need:
 * group members, owners, PIM for Groups eligibility and AU names.
 *
 * A failed per-object read becomes `null` in its map, which `buildRows` turns
 * into an "could not be read" entry — never into "has none".
 */
async function resolvePaths(
  graphFetch: GraphFetchFn,
  betaBase: string,
  holdings: DirectHolding[],
  readGroupEligibility: boolean,
  onProgress: ProgressFn,
  skipGroupActivations = false,
) {
  // Every id a row names: holders, consenting users, and the administrative
  // unit or object a role is scoped to — all directory objects, so one call.
  const ids = new Set<string>();
  for (const h of holdings) {
    ids.add(h.principalId);
    if (h.consentUserId) ids.add(h.consentUserId);
    if (h.scopeId && h.scopeId !== "/") ids.add(scopeObjectId(h.scopeId));
  }
  onProgress(`Resolving ${ids.size.toLocaleString()} directory objects…`);
  const objects = await getByIds(graphFetch, [...ids]);

  // Only resolved holders are expanded. An id getByIds does not return is an
  // object that no longer exists; its row stays, labelled as Graph named it.
  const kindOf = (id: string) => {
    const object = objects.get(id);
    return object ? toHolder(object).kind : "unknown";
  };
  const holderIds = [...new Set(holdings.map((h) => h.principalId))];
  const groupIds = new Set(holderIds.filter((id) => kindOf(id) === "group"));
  const roleGroupIds = new Set(
    holdings.filter((h) => h.rightType === "role" && groupIds.has(h.principalId)).map((h) => h.principalId),
  );
  // Managed identities have no owners — Azure owns their lifecycle.
  const servicePrincipals = holderIds
    .filter((id) => kindOf(id) === "servicePrincipal")
    .map((id) => objects.get(id)!);

  onProgress("Reading group members, owners and PIM for Groups…");
  const [members, groupOwners, servicePrincipalOwners, groupEligibility, groupAssignments] = await Promise.all([
    readPerGroup(groupIds, (id) =>
      fetchAllPages<DirectoryObjectInfo>(graphFetch, `${betaBase}/groups/${id}/members?$select=${OBJECT_SELECT}&$top=999`, SCOPES),
    ),
    readPerGroup(groupIds, (id) =>
      fetchAllPages<DirectoryObjectInfo>(graphFetch, `${betaBase}/groups/${id}/owners?$select=${OBJECT_SELECT}&$top=999`, SCOPES),
    ),
    readServicePrincipalOwners(graphFetch, servicePrincipals),
    readGroupEligibility
      ? readPerGroup(roleGroupIds, (id) =>
          fetchAllPages<RawGroupEligibility>(
            graphFetch,
            `/identityGovernance/privilegedAccess/group/eligibilitySchedules?$filter=groupId eq '${id}'&$expand=principal`,
            PIM_GROUP_READ_SCOPES,
          ),
        )
      : Promise.resolve(new Map<string, RawGroupEligibility[] | null>()),
    readGroupEligibility && skipGroupActivations
      ? readPerGroup(roleGroupIds, (id) =>
          fetchAllPages<RawGroupAssignmentInstance>(
            graphFetch,
            `/identityGovernance/privilegedAccess/group/assignmentScheduleInstances?$filter=groupId eq '${id}'&$select=principalId,accessId,assignmentType`,
            PIM_GROUP_ASSIGNMENT_SCOPES,
          ),
        )
      : Promise.resolve(new Map<string, RawGroupAssignmentInstance[] | null>()),
  ]);

  const owners = new Map<string, DirectoryObjectInfo[] | null>(servicePrincipalOwners);
  for (const [id, list] of groupOwners) owners.set(ownersKey("group", id), list);

  const built = buildRows(holdings, { objects, members, owners, groupEligibility });
  if (groupAssignments.size === 0) return built;

  // Without the activations of a group, an active member cannot be told from
  // an activated one — that group is a gap of this run, not "no activations".
  const unreadable = [...built.unreadable];
  for (const [id, list] of groupAssignments) {
    if (list !== null || unreadable.some((o) => o.kind === "group" && o.id === id)) continue;
    unreadable.push({ id, displayName: objects.get(id)?.displayName ?? id, kind: "group" });
  }
  return { rows: dropGroupActivations(built.rows, groupAssignments), unreadable };
}

/**
 * Resolve directory objects by id, 1000 per request. Also names the tenant documentation's CA
 * principals, and Role Assignments' apps and scope objects with its own, narrower scopes.
 */
export async function getByIds(graphFetch: GraphFetchFn, ids: string[], scopes: string[] = SCOPES): Promise<Map<string, DirectoryObjectInfo>> {
  const objects = new Map<string, DirectoryObjectInfo>();
  // One non-GUID in the list makes Graph reject the whole request.
  const guids = ids.filter(isGuid);
  for (let i = 0; i < guids.length; i += GET_BY_IDS_MAX) {
    const response = await graphFetch("/directoryObjects/getByIds", {
      method: "POST",
      // POST only because the id list is long — a read, safe to repeat
      retryThrottled: true,
      scopes,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: guids.slice(i, i + GET_BY_IDS_MAX) }),
    });
    const data = (await response.json()) as { value?: DirectoryObjectInfo[] };
    for (const object of data.value ?? []) objects.set(object.id, object);
  }
  return objects;
}

/**
 * One read per group, bounded. Beta reads cannot go through `graphBatch`
 * (v1.0 only), so this is the fan-out for them. A failed read is `null`.
 */
async function readPerGroup<T>(
  groupIds: ReadonlySet<string>,
  read: (id: string) => Promise<T[]>,
): Promise<Map<string, T[] | null>> {
  const result = new Map<string, T[] | null>();
  await runPool([...groupIds], CONCURRENCY, async (id) => {
    try {
      result.set(id, await read(id));
    } catch {
      result.set(id, null);
    }
  });
  return result;
}

/**
 * Owners of each service principal and of its application, batched.
 *
 * The application read 404s for every app whose registration lives in another
 * tenant (every multi-tenant and Microsoft app): that is "no application here",
 * so it counts as no owners, not as a failed read. An object holds at most 100
 * owners, so `$top=999` is always a single page.
 */
async function readServicePrincipalOwners(
  graphFetch: GraphFetchFn,
  servicePrincipals: DirectoryObjectInfo[],
): Promise<Map<string, DirectoryObjectInfo[] | null>> {
  const requests: BatchRequest[] = [];
  for (const sp of servicePrincipals) {
    requests.push({
      id: ownersKey("servicePrincipal", sp.id),
      url: `/servicePrincipals/${sp.id}/owners?$select=${OBJECT_SELECT}&$top=999`,
    });
    if (sp.appId) {
      requests.push({
        id: ownersKey("application", sp.appId),
        url: `/applications(appId='${sp.appId}')/owners?$select=${OBJECT_SELECT}&$top=999`,
      });
    }
  }
  const owners = new Map<string, DirectoryObjectInfo[] | null>();
  if (requests.length === 0) return owners;

  let results: Awaited<ReturnType<typeof graphBatch>>;
  try {
    results = await graphBatch(graphFetch, requests, SCOPES);
  } catch (err) {
    // A 403 on every owner read is a refusal for this path only: the direct
    // holdings are already read, so they stay and every owner set is named
    // as unreadable instead of sinking the whole result.
    if (err instanceof GraphApiError && err.status === 403) {
      for (const { id } of requests) owners.set(id, null);
      return owners;
    }
    throw err;
  }
  for (const { id } of requests) {
    const res = results.get(id);
    if (res?.status === 404 && id.startsWith("application:")) {
      owners.set(id, []);
      continue;
    }
    owners.set(id, res?.status === 200 ? (res.body as GraphPagedResponse<DirectoryObjectInfo>).value : null);
  }
  return owners;
}
