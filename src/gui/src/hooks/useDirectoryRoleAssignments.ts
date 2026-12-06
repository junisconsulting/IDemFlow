import { useState, useCallback, useEffect, useMemo } from "react";
import { useActiveTenantId } from "@/contexts/TenantContext";
import { useCaGovernance } from "@/hooks/useCaGovernance";
import { useCustomRoleVerdicts } from "@/hooks/useCustomRoleVerdicts";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { DIRECTORY_ROLE_READ_SCOPES, PIM_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { fetchAllPages } from "@/lib/graphHelpers";
import { isManagedGroup } from "@/lib/naming";
import { activeStateLookup, assignmentTierLookup, summarizeRoleAssignments } from "@/lib/tiering/roleAssignments";
import type { ActiveInstance, DirectoryPrincipal } from "@/lib/tiering/t0Protection";
import { read } from "@/lib/tiering/t0ProtectionReads";
import type {
  AssignmentState,
  DirectoryRoleAssignment,
  EnrichedRoleAssignment,
  RoleAssignmentSummary,
} from "@/types/directoryRole";

/** What the two PIM reads said about the tenant, for the page's notes. */
export interface PimReadNotes {
  /** The tenant has no Entra ID P2, so there is no PIM: every active assignment is permanent */
  unlicensed: boolean;
  /** Why the eligibilities could not be read (licence aside), or null */
  eligibleUnreadable: string | null;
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

/** The principal's kind from its `@odata.type`; a principal that did not expand counts as a user, as before. */
function principalTypeOf(principal: DirectoryPrincipal | null | undefined): DirectoryRoleAssignment["principalType"] {
  const odataType = principal?.["@odata.type"] ?? "";
  if (odataType.includes("group")) return "group";
  if (odataType.includes("servicePrincipal")) return "servicePrincipal";
  return "user";
}

interface DirectoryRoleAssignmentsResult {
  /** All role assignments and eligibilities, enriched with tier, state and governance data */
  assignments: EnrichedRoleAssignment[];
  /** Summary statistics */
  summary: RoleAssignmentSummary;
  /** What the PIM reads said: no P2, or eligibilities unreadable */
  pim: PimReadNotes;
  /** The declared break-glass accounts are not known: the CA governance store is unread or unreadable */
  breakGlassUnknown: boolean;
  /** Whether the fetch is in progress */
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
  const [pim, setPim] = useState<PimReadNotes>({ unlicensed: false, eligibleUnreadable: null });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();
  const verdicts = useCustomRoleVerdicts();
  const { forTenant, hold: breakGlassHold } = useCaGovernance();
  const tenantId = useActiveTenantId();

  const fetchAssignments = useCallback(async () => {
    setIsLoading(true);
    setError(null);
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
          principalType: principalTypeOf(principal),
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
      setUntiered([
        ...withRoleDef.map((item) => toRow(item, principalById.get(item.id), activeState)),
        ...(eligibilities.ok ? eligibilities.value : [])
          .filter((e) => !e.memberType || e.memberType === "Direct")
          .map((e) => toRow(e, e.principal ?? undefined, () => eligible)),
      ]);
      setPim({
        unlicensed: (!instances.ok && instances.unlicensed === true) || (!eligibilities.ok && eligibilities.unlicensed === true),
        eligibleUnreadable: !eligibilities.ok && !eligibilities.unlicensed ? eligibilities.reason : null,
      });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch]);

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

  const summary = useMemo(() => summarizeRoleAssignments(assignments), [assignments]);

  const { refetch: refetchVerdicts } = verdicts;
  const refetch = useCallback(async () => {
    await Promise.all([fetchAssignments(), refetchVerdicts()]);
  }, [fetchAssignments, refetchVerdicts]);

  // Built-in roles show at once; a custom role stays Unknown until its verdict is in.
  return { assignments, summary, pim, breakGlassUnknown: breakGlassHold !== null, isLoading, error, refetch };
}
