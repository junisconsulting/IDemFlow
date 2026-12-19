import { useState, useCallback, useEffect, useMemo } from "react";
import { useActiveTenantId } from "@/contexts/TenantContext";
import { useCaGovernance } from "@/hooks/useCaGovernance";
import { useCustomRoleVerdicts } from "@/hooks/useCustomRoleVerdicts";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { DIRECTORY_ROLE_READ_SCOPES, PIM_READ_SCOPES } from "@/config/authConfig";
import { getByIds } from "@/lib/access/resolvers/permissionCheck";
import { appTypeOf } from "@/lib/apps/appType";
import { getErrorMessage } from "@/lib/errors";
import { fetchAllPages } from "@/lib/graphHelpers";
import { isManagedGroup } from "@/lib/naming";
import { activeStateLookup, assignmentTierLookup, principalTypeOf } from "@/lib/tiering/roleAssignments";
import type { ReadOutcome, RoleTaskReads } from "@/lib/tiering/roleAssignmentTasks";
import type { ActiveInstance, DirectoryPrincipal, Read } from "@/lib/tiering/t0Protection";
import { read, readAuNames } from "@/lib/tiering/t0ProtectionReads";
import type { AssignmentState, DirectoryRoleAssignment, EnrichedRoleAssignment } from "@/types/directoryRole";

/** The reads that come with the role reads themselves (the rest join in the hook). */
type OwnReads = Pick<RoleTaskReads, "schedules" | "eligibilities" | "directoryObjects" | "auNames">;

/** A read's outcome for the task list; a missing P2 licence is an answer, not a failure (decision 15). */
function outcome(r: Read<unknown>): ReadOutcome {
  return r.ok || r.unlicensed ? { ok: true } : { ok: false, reason: r.reason };
}

/** An assignment or eligibility as one of the two reads below returns it. */
interface RawGrant {
  id: string;
  roleDefinitionId: string;
  principalId: string;
  directoryScopeId?: string | null;
  /** Eligibility only: "Group" = a member's copy of a group's eligibility, which is listed itself. */
  memberType?: string | null;
  principal?: DirectoryPrincipal | null;
  roleDefinition?: { displayName?: string | null; isBuiltIn?: boolean | null } | null;
}

interface DirectoryRoleAssignmentsResult {
  /** All role assignments and eligibilities, enriched with tier, state, app kind, scope name and governance data */
  assignments: EnrichedRoleAssignment[];
  /** Every read the task list depends on, or null while one is still loading (spec role-assignments-tasks, decision 16) */
  reads: RoleTaskReads | null;
  /** The tenant has no Entra ID P2, so there is no PIM: every active assignment is permanent */
  pimUnlicensed: boolean;
  /** How many break-glass accounts the CA governance store declares for this tenant */
  declaredBreakGlass: number;
  /** Whether the role reads are in progress */
  isLoading: boolean;
  /** Error message */
  error: string | null;
  /** Re-fetch from Graph API */
  refetch: () => Promise<void>;
}

/**
 * Hook for fetching ALL directory role assignments in the tenant.
 *
 * Unlike usePimRoleAssignments (which only sees PIM-managed assignments),
 * this hook uses /roleManagement/directory/roleAssignments which returns
 * EVERY assignment — including direct permanent ones made outside PIM.
 *
 * Each assignment is enriched with:
 * - Tier from the tier data, by role definition id (= template id for built-in roles);
 *   a custom role's from this tenant's verdict on it (ADR 0025), read once and shared
 *   with T0 Protection and Role Classification
 * - State from PIM's schedule instances (permanent, time-bound, activated), plus
 *   the eligibilities as rows of their own (spec role-assignment-state)
 * - Declared break-glass accounts, from the CA governance store
 * - Managed group detection (grp-* naming convention)
 *
 * Uses the directory role read scopes (RoleManagement.Read.Directory) and,
 * for the two PIM reads, the PIM read scopes PIM Overview and T0 Protection use.
 */
export function useDirectoryRoleAssignments(): DirectoryRoleAssignmentsResult {
  const [untiered, setUntiered] = useState<Omit<EnrichedRoleAssignment, "tier" | "isBreakGlass">[]>([]);
  const [ownReads, setOwnReads] = useState<OwnReads | null>(null);
  const [pimUnlicensed, setPimUnlicensed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();
  const verdicts = useCustomRoleVerdicts();
  const { forTenant, hold: breakGlassHold, isLoading: breakGlassLoading } = useCaGovernance();
  const tenantId = useActiveTenantId();

  const fetchAssignments = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setOwnReads(null);
    try {
      // Microsoft Graph v1.0 rejects multi-property $expand on
      // /roleManagement/directory/roleAssignments with
      // "Only one property can be expanded in a single query." The
      // same endpoint also rejects nested $select inside $expand and
      // $top, identical to the other roleManagement/directory
      // endpoints. We split into two parallel paginated fetches —
      // one expanding roleDefinition, one expanding principal — and
      // merge by assignment id. The two PIM reads beside them say how
      // each assignment is held, and add the eligibilities; they never
      // fail the page (spec role-assignment-state, decisions 3–7).
      const [withRoleDef, withPrincipal, instances, eligibilities] = await Promise.all([
        fetchAllPages<RawGrant>(
          graphFetch,
          "/roleManagement/directory/roleAssignments?$expand=roleDefinition",
          DIRECTORY_ROLE_READ_SCOPES,
        ),
        fetchAllPages<RawGrant>(
          graphFetch,
          "/roleManagement/directory/roleAssignments?$expand=principal",
          DIRECTORY_ROLE_READ_SCOPES,
        ),
        read(() =>
          fetchAllPages<ActiveInstance>(
            graphFetch,
            "/roleManagement/directory/roleAssignmentScheduleInstances",
            PIM_READ_SCOPES,
          ),
        ),
        read(() =>
          fetchAllPages<RawGrant>(
            graphFetch,
            "/roleManagement/directory/roleEligibilityScheduleInstances?$expand=principal,roleDefinition",
            PIM_READ_SCOPES,
          ),
        ),
      ]);

      // Look up the principal payload by assignment id from the
      // second call. Both queries return the same assignment set so
      // every id from `withRoleDef` should hit, but we degrade
      // gracefully to "no display name" if Graph paginated
      // differently between the two calls.
      const principalById = new Map<string, DirectoryPrincipal>();
      for (const item of withPrincipal) {
        if (item.principal) principalById.set(item.id, item.principal);
      }

      /** One row: the assignment or eligibility, its state and its managed-group flag. */
      const toRow = (item: RawGrant, principal: DirectoryPrincipal | undefined, state: (a: DirectoryRoleAssignment) => AssignmentState) => {
        const a: DirectoryRoleAssignment = {
          id: item.id,
          roleDefinitionId: item.roleDefinitionId,
          roleDisplayName: item.roleDefinition?.displayName ?? undefined,
          isBuiltInRole: item.roleDefinition?.isBuiltIn !== false,
          principalId: item.principalId,
          principalDisplayName: principal?.displayName ?? undefined,
          principalType: principalTypeOf(principal?.["@odata.type"]),
          directoryScopeId: item.directoryScopeId ?? "/",
        };
        return {
          ...a,
          isManagedGroup:
            a.principalType === "group" && a.principalDisplayName != null && isManagedGroup(a.principalDisplayName),
          state: state(a),
        };
      };

      const activeState = activeStateLookup(instances);
      const eligible: AssignmentState = { kind: "eligible" };
      const rows = [
        ...withRoleDef.map((item) => toRow(item, principalById.get(item.id), activeState)),
        ...(eligibilities.ok ? eligibilities.value : [])
          .filter((e) => !e.memberType || e.memberType === "Direct")
          .map((e) => toRow(e, e.principal ?? undefined, () => eligible)),
      ];

      // The apps' owning tenants and the names of scopes (decisions 7, 19, 20, 25): one getByIds for
      // the apps and single-object scopes, one batch for the administrative units, as T0 Protection
      // reads them. Neither fails the page; an unread value shows as "owner unknown" or "not readable".
      const unique = (xs: string[]) => [...new Set(xs)];
      const auId = (scope: string) => scope.match(/^\/administrativeUnits\/(.+)$/i)?.[1];
      const objectId = (scope: string) => (scope !== "/" && !auId(scope) ? scope.slice(1) : undefined);
      const objectIds = unique([
        ...rows.filter((r) => r.principalType === "servicePrincipal").map((r) => r.principalId),
        ...rows.flatMap((r) => objectId(r.directoryScopeId) ?? []),
      ]);
      const auIds = unique(rows.flatMap((r) => auId(r.directoryScopeId) ?? []));
      const [objects, auNames] = await Promise.all([
        // getByIds leaves out what is not a GUID; both send nothing for an empty list.
        read(() => getByIds(graphFetch, objectIds, DIRECTORY_ROLE_READ_SCOPES)),
        read(() => readAuNames(graphFetch, auIds)),
      ]);
      const objectById = objects.ok ? objects.value : new Map();
      const auNameById = auNames.ok ? auNames.value : new Map<string, string>();

      setUntiered(
        rows.map((r) => {
          const sp = r.principalType === "servicePrincipal" ? objectById.get(r.principalId) : undefined;
          const au = auId(r.directoryScopeId);
          const object = objectId(r.directoryScopeId);
          return {
            ...r,
            ...(r.principalType === "servicePrincipal"
              ? {
                  appKind: sp
                    ? appTypeOf({ servicePrincipalType: sp.servicePrincipalType ?? "", appOwnerOrganizationId: sp.appOwnerOrganizationId ?? null }, tenantId)
                    : ("ownerUnknown" as const),
                }
              : {}),
            ...(au ? { scopeName: auNameById.get(au) ?? null } : object ? { scopeName: objectById.get(object)?.displayName ?? null } : {}),
          };
        }),
      );
      setPimUnlicensed((!instances.ok && instances.unlicensed === true) || (!eligibilities.ok && eligibilities.unlicensed === true));
      setOwnReads({
        schedules: outcome(instances),
        eligibilities: outcome(eligibilities),
        directoryObjects: outcome(objects),
        // An administrative unit whose name did not come back counts as unread (decision 20).
        auNames: auNames.ok && auNames.value.size < auIds.length ? { ok: false, reason: "Some names could not be read." } : outcome(auNames),
      });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch, tenantId]);

  useEffect(() => {
    fetchAssignments();
  }, [fetchAssignments]);

  // The tier and the break-glass flag join here, so a custom role's verdict or the
  // break-glass list arriving later needs no second read.
  const breakGlassIds = forTenant(tenantId).breakGlassUserIds;
  const assignments = useMemo((): EnrichedRoleAssignment[] => {
    const tierOf = assignmentTierLookup(verdicts.data);
    const breakGlass = new Set((breakGlassIds ?? []).map((id) => id.toLowerCase()));
    return untiered.map((a) => ({
      ...a,
      tier: tierOf(a),
      isBreakGlass: breakGlassHold ? undefined : breakGlass.has(a.principalId.toLowerCase()),
    }));
  }, [untiered, verdicts.data, breakGlassIds, breakGlassHold]);

  // The two reads that join here: the CA governance store and the custom-role verdicts.
  const reads = useMemo((): RoleTaskReads | null => {
    if (!ownReads || breakGlassLoading || !verdicts.data) return null;
    return {
      ...ownReads,
      breakGlass: breakGlassHold ? { ok: false, reason: breakGlassHold } : { ok: true },
      verdicts: outcome(verdicts.data),
    };
  }, [ownReads, breakGlassLoading, breakGlassHold, verdicts.data]);

  const { refetch: refetchVerdicts } = verdicts;
  const refetch = useCallback(async () => {
    await Promise.all([fetchAssignments(), refetchVerdicts()]);
  }, [fetchAssignments, refetchVerdicts]);

  // Built-in roles show at once; a custom role stays Unknown until its verdict is in.
  return {
    assignments,
    reads,
    pimUnlicensed,
    declaredBreakGlass: breakGlassIds?.length ?? 0,
    isLoading,
    error,
    refetch,
  };
}
