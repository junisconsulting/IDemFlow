import { useState, useCallback, useEffect, useMemo } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { PIM_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import type {
  PimEligibleAssignment,
  PimActiveAssignment,
  PimSummary,
} from "@/types/pim";

/** The principal's `@odata.type` as the short type the PIM rows carry. */
const PRINCIPAL_TYPES: Record<string, PimActiveAssignment["principalType"]> = {
  "#microsoft.graph.user": "user",
  "#microsoft.graph.group": "group",
  "#microsoft.graph.servicePrincipal": "servicePrincipal",
};

/**
 * Whether an active assignment is a permanent one held directly by a user:
 * assigned (not activated), without an end date, and not inherited through a
 * group. Same rule as T0 Protection, so a group's standing role is not counted
 * once per member.
 */
export function isPermanentUserAssignment(a: PimActiveAssignment): boolean {
  return (
    a.assignmentType.toLowerCase() === "assigned" &&
    !a.endDateTime &&
    // A missing memberType counts as direct, as T0 Protection reads it.
    (!a.memberType || a.memberType === "Direct") &&
    a.principalType === "user"
  );
}

/** Count eligible, active and permanent user assignments for the PIM Overview. */
export function summarizePim(
  eligible: PimEligibleAssignment[],
  active: PimActiveAssignment[],
): PimSummary {
  const permanentActive = active.filter(isPermanentUserAssignment);
  const currentlyActivated = active.filter((a) => a.assignmentType === "Activated");
  return {
    totalEligible: eligible.length,
    totalActive: active.length,
    permanentActive: permanentActive.length,
    currentlyActivated: currentlyActivated.length,
    rolesWithEligible: new Set(eligible.map((e) => e.roleDefinitionId)).size,
    rolesWithPermanentActive: new Set(permanentActive.map((a) => a.roleDefinitionId)).size,
  };
}

interface PimRoleAssignmentsResult {
  /** All eligible role assignments (users who CAN activate) */
  eligible: PimEligibleAssignment[];
  /** All active role assignments (currently active — both permanent and activated) */
  active: PimActiveAssignment[];
  /** Summary statistics */
  summary: PimSummary;
  /** Whether the fetch is in progress */
  isLoading: boolean;
  /** Error message */
  error: string | null;
  /** Re-fetch from Graph API */
  refetch: () => Promise<void>;
}

/**
 * Hook for fetching PIM role assignment data from the tenant.
 *
 * Uses the roleManagement/directory APIs:
 * - roleEligibilityScheduleInstances: who is eligible for what
 * - roleAssignmentScheduleInstances: who has active assignments (permanent + activated)
 *
 * The response includes principal and role definition details via $expand.
 */
export function usePimRoleAssignments(): PimRoleAssignmentsResult {
  const [eligible, setEligible] = useState<PimEligibleAssignment[]>([]);
  const [active, setActive] = useState<PimActiveAssignment[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();

  /** Fetch eligible and active assignments in parallel */
  const fetchAssignments = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      // Fetch eligible assignments.
      //
      // Microsoft Graph v1.0 rejects two things on roleManagement/directory
      // schedule-instance endpoints that we used to send:
      //   1. Nested `$select` inside `$expand` (e.g.
      //      `$expand=principal($select=displayName)`) — the server
      //      returns "InvalidFilter: The filter is invalid." even though
      //      the docs list $expand as supported.
      //   2. `$top` is not documented for these endpoints and the same
      //      generic InvalidFilter is raised when it's present.
      // We use plain `$expand=principal,roleDefinition` and let Graph use
      // its default page size; pagination via @odata.nextLink still works.
      const eligiblePromise = (async () => {
        const items: PimEligibleAssignment[] = [];
        let url: string | null =
          "/roleManagement/directory/roleEligibilityScheduleInstances?$expand=principal,roleDefinition";
        while (url) {
          const response = await graphFetch(url, { scopes: PIM_READ_SCOPES });
          const data = await response.json();
          for (const item of data.value ?? []) {
            items.push({
              id: item.id,
              roleDefinitionId: item.roleDefinitionId,
              roleDisplayName: item.roleDefinition?.displayName ?? undefined,
              principalId: item.principalId,
              principalDisplayName: item.principal?.displayName ?? undefined,
              directoryScopeId: item.directoryScopeId,
              scheduleInfo: item.scheduleInfo,
              status: item.status,
            });
          }
          url = data["@odata.nextLink"] ?? null;
        }
        return items;
      })();

      // Fetch active assignments — same query-shape constraints as
      // eligibility (no nested $select, no $top). See the eligibility
      // block above for the rationale.
      const activePromise = (async () => {
        const items: PimActiveAssignment[] = [];
        let url: string | null =
          "/roleManagement/directory/roleAssignmentScheduleInstances?$expand=principal,roleDefinition";
        while (url) {
          const response = await graphFetch(url, { scopes: PIM_READ_SCOPES });
          const data = await response.json();
          for (const item of data.value ?? []) {
            items.push({
              id: item.id,
              roleDefinitionId: item.roleDefinitionId,
              roleDisplayName: item.roleDefinition?.displayName ?? undefined,
              principalId: item.principalId,
              principalDisplayName: item.principal?.displayName ?? undefined,
              directoryScopeId: item.directoryScopeId,
              principalType: PRINCIPAL_TYPES[item.principal?.["@odata.type"]],
              assignmentType: item.assignmentType ?? "Assigned",
              memberType: item.memberType ?? undefined,
              // The instance has no scheduleInfo; its own endDateTime is null when it never ends.
              endDateTime: item.endDateTime ?? null,
              status: item.status,
            });
          }
          url = data["@odata.nextLink"] ?? null;
        }
        return items;
      })();

      const [eligibleResult, activeResult] = await Promise.all([
        eligiblePromise,
        activePromise,
      ]);

      setEligible(eligibleResult);
      setActive(activeResult);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch]);

  useEffect(() => {
    fetchAssignments();
  }, [fetchAssignments]);

  /** Compute summary statistics */
  const summary = useMemo(() => summarizePim(eligible, active), [eligible, active]);

  return {
    eligible,
    active,
    summary,
    isLoading,
    error,
    refetch: fetchAssignments,
  };
}
