/**
 * Entra directory-role resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch and returns rows. The pure rules — scope parsing,
 * dedupe — live one level up in `lib/access/*.ts`, the tier lookup in
 * `lib/tiering/roleTiering.ts`; this module only does the I/O and the
 * projection into AccessAssignment.
 *
 * This is the ONLY fatal plane: without it there is no result at all, so
 * nothing here is caught and degraded. Every other plane is best-effort.
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { DIRECTORY_ROLE_READ_SCOPES, PIM_READ_SCOPES } from "@/config/authConfig";
import { parseDirectoryScope } from "@/lib/access/scope";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import { principalPath } from "@/lib/access/principal";
import { isPremiumLicenseError } from "@/lib/errors";
import type {
  AccessAssignment,
  AccessPrincipal,
  AccessVia,
  PimReadStatus,
} from "@/types/access";

/** Raw directory role assignment (with roleDefinition $expand). */
export interface RawRoleAssignment {
  id: string;
  roleDefinitionId: string;
  principalId: string;
  directoryScopeId?: string;
  roleDefinition?: { displayName?: string };
}

/** Raw PIM schedule instance (eligibility or active), roleDefinition $expand. */
interface RawScheduleInstance {
  id: string;
  roleDefinitionId: string;
  directoryScopeId?: string;
  /** Only present on active (roleAssignmentScheduleInstances): "Assigned" | "Activated". */
  assignmentType?: string;
  roleDefinition?: { displayName?: string };
}

/** Raw transitive group membership entry. */
export interface RawGroup {
  id: string;
  displayName?: string;
  // Nullable on real Graph: null/absent both mean "not role-assignable".
  // The role-assignable subset is derived with a truthy filter, so null works.
  isAssignableToRole?: boolean | null;
  /** Present so the SharePoint plane can pick out the Microsoft 365 groups. */
  groupTypes?: string[] | null;
}

/** Directory roles for one principal, plus what PIM could tell us about them. */
export interface PrincipalRolesResult {
  assignments: AccessAssignment[];
  pimStatus: PimReadStatus;
}

/** A principal (the user, or one of their role-assignable groups) to resolve. */
export interface PrincipalRef {
  id: string;
  via: AccessVia;
}

/**
 * Read a principal's transitive (nested) group membership.
 *
 * Feeds five planes, so it runs first and its result is passed around rather
 * than re-read: role attribution needs the role-assignable subset, while Azure,
 * Defender and Billing attribute through the full set.
 *
 * Service principals can be members of security groups (not Microsoft 365
 * ones), and the same navigation answers for them — only the collection
 * segment differs.
 */
export function fetchTransitiveGroups(
  graphFetch: GraphFetchFn,
  principal: AccessPrincipal,
): Promise<RawGroup[]> {
  const base = principalPath(principal.kind);
  return fetchAllPages<RawGroup>(
    graphFetch,
    `/${base}/${principal.id}/transitiveMemberOf/microsoft.graph.group?$select=id,displayName,isAssignableToRole,groupTypes&$count=true`,
    DIRECTORY_ROLE_READ_SCOPES,
    { ConsistencyLevel: "eventual" },
  );
}

/**
 * Resolve every directory role for one principal.
 *
 * `withEligible` decides whether the PIM eligibility read is made at all: an
 * ordinary service principal cannot hold an eligible assignment, so the request
 * would always come back empty — see canHoldEligibleRoles() for the one
 * exception.
 */
export async function resolvePrincipalRoles(
  graphFetch: GraphFetchFn,
  principal: PrincipalRef,
  withEligible = true,
): Promise<PrincipalRolesResult> {
  const pid = principal.id;
  // Why the PIM reads returned nothing, if they returned nothing. Both reads
  // write it; a licence verdict wins over a generic failure because it is the
  // more specific explanation and it makes the absence legitimate.
  let pimStatus: PimReadStatus = "ok";
  const notePimFailure = (err: unknown) => {
    if (isPremiumLicenseError(err)) pimStatus = "unlicensed";
    else if (pimStatus === "ok") pimStatus = "unreadable";
  };

  // Active/effective assignments are authoritative for "holds now" — this
  // endpoint returns EVERY active assignment (permanent + PIM-activated),
  // unlike the PIM schedule endpoints which only see PIM-managed ones.
  const activePromise = fetchAllPages<RawRoleAssignment>(
    graphFetch,
    `/roleManagement/directory/roleAssignments?$filter=principalId eq '${pid}'&$expand=roleDefinition`,
    DIRECTORY_ROLE_READ_SCOPES,
  );

  // PIM detail is best-effort: it enriches (eligible + permanent/activated
  // split) but must never sink the authoritative active set above if a
  // PIM scope/consent hiccup makes these 400/403.
  const activatedPromise = fetchAllPages<RawScheduleInstance>(
    graphFetch,
    `/roleManagement/directory/roleAssignmentScheduleInstances?$filter=principalId eq '${pid}'&$expand=roleDefinition`,
    PIM_READ_SCOPES,
  ).catch((err) => {
    notePimFailure(err);
    return [] as RawScheduleInstance[];
  });

  const eligiblePromise = withEligible
    ? fetchAllPages<RawScheduleInstance>(
        graphFetch,
        `/roleManagement/directory/roleEligibilityScheduleInstances?$filter=principalId eq '${pid}'&$expand=roleDefinition`,
        PIM_READ_SCOPES,
      ).catch((err) => {
        notePimFailure(err);
        return [] as RawScheduleInstance[];
      })
    : Promise.resolve<RawScheduleInstance[]>([]);

  const [active, activated, eligible] = await Promise.all([
    activePromise,
    activatedPromise,
    eligiblePromise,
  ]);

  // Keys of currently-ACTIVATED (temporary PIM) assignments, so we can
  // flag them apart from standing/permanent ones. Key = role + scope.
  const activatedKeys = new Set(
    activated
      .filter((a) => a.assignmentType === "Activated")
      .map((a) => `${a.roleDefinitionId}|${a.directoryScopeId ?? "/"}`),
  );

  const activeAssignments: AccessAssignment[] = active.map((a) => {
    const scopeId = a.directoryScopeId ?? "/";
    const parsed = parseDirectoryScope(scopeId);
    const isActivated = activatedKeys.has(`${a.roleDefinitionId}|${scopeId}`);
    return {
      key: `entra-active:${a.id}`,
      plane: "entra",
      roleId: a.roleDefinitionId,
      roleName: a.roleDefinition?.displayName ?? a.roleDefinitionId,
      scopeLevel: parsed.level,
      scopeId: parsed.administrativeUnitId ?? scopeId,
      via: principal.via,
      state: isActivated ? "active-pim" : "active-permanent",
      // A built-in role's definition id is its template id; custom roles are Unclassified.
      tier: entraRoleTier(a.roleDefinitionId),
    };
  });

  const eligibleAssignments: AccessAssignment[] = eligible.map((e) => {
    const scopeId = e.directoryScopeId ?? "/";
    const parsed = parseDirectoryScope(scopeId);
    return {
      key: `entra-eligible:${e.id}`,
      plane: "entra",
      roleId: e.roleDefinitionId,
      roleName: e.roleDefinition?.displayName ?? e.roleDefinitionId,
      scopeLevel: parsed.level,
      scopeId: parsed.administrativeUnitId ?? scopeId,
      via: principal.via,
      state: "eligible",
      tier: entraRoleTier(e.roleDefinitionId),
    };
  });

  return {
    assignments: [...activeAssignments, ...eligibleAssignments],
    pimStatus,
  };
}

/** Resolve the display names of the AU scopes that actually appear, in place. */
export async function resolveAuNames(
  graphFetch: GraphFetchFn,
  assignments: AccessAssignment[],
): Promise<void> {
  const auIds = [
    ...new Set(
      assignments
        .filter((a) => a.scopeLevel === "administrativeUnit")
        .map((a) => a.scopeId),
    ),
  ];
  if (auIds.length === 0) return;

  const names = new Map<string, string>();
  await Promise.all(
    auIds.map(async (id) => {
      try {
        const res = await graphFetch(
          `/directory/administrativeUnits/${id}?$select=id,displayName`,
          { scopes: DIRECTORY_ROLE_READ_SCOPES },
        );
        const au = (await res.json()) as { displayName?: string };
        if (au.displayName) names.set(id, au.displayName);
      } catch {
        // Leave unresolved AUs showing their id (as muted secondary text).
      }
    }),
  );

  for (const a of assignments) {
    if (a.scopeLevel === "administrativeUnit") {
      a.scopeName = names.get(a.scopeId);
    }
  }
}
