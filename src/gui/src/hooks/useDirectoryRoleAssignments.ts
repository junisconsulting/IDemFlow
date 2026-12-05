import { useState, useCallback, useEffect, useMemo } from "react";
import { useCustomRoleVerdicts } from "@/hooks/useCustomRoleVerdicts";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { DIRECTORY_ROLE_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { isManagedGroup } from "@/lib/naming";
import { assignmentTierLookup, summarizeRoleAssignments } from "@/lib/tiering/roleAssignments";
import type {
  DirectoryRoleAssignment,
  EnrichedRoleAssignment,
  RoleAssignmentSummary,
} from "@/types/directoryRole";

interface DirectoryRoleAssignmentsResult {
  /** All role assignments enriched with tier and governance data */
  assignments: EnrichedRoleAssignment[];
  /** Summary statistics */
  summary: RoleAssignmentSummary;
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
 * - Assignment method detection (direct-user vs. via-group)
 * - Managed group detection (grp-* naming convention)
 *
 * Uses the directory role read scopes (RoleManagement.Read.Directory).
 */
export function useDirectoryRoleAssignments(): DirectoryRoleAssignmentsResult {
  const [untiered, setUntiered] = useState<Omit<EnrichedRoleAssignment, "tier">[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();
  const verdicts = useCustomRoleVerdicts();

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
      // merge by assignment id.
      async function fetchAllPages(
        startUrl: string,
      ): Promise<Array<Record<string, unknown>>> {
        const items: Array<Record<string, unknown>> = [];
        let url: string | null = startUrl;
        while (url) {
          const response = await graphFetch(url, {
            scopes: DIRECTORY_ROLE_READ_SCOPES,
          });
          const data = await response.json();
          for (const it of (data.value ?? []) as Array<Record<string, unknown>>) {
            items.push(it);
          }
          url = data["@odata.nextLink"] ?? null;
        }
        return items;
      }

      const [withRoleDef, withPrincipal] = await Promise.all([
        fetchAllPages(
          "/roleManagement/directory/roleAssignments?$expand=roleDefinition",
        ),
        fetchAllPages(
          "/roleManagement/directory/roleAssignments?$expand=principal",
        ),
      ]);

      // Look up the principal payload by assignment id from the
      // second call. Both queries return the same assignment set so
      // every id from `withRoleDef` should hit, but we degrade
      // gracefully to "no display name" if Graph paginated
      // differently between the two calls.
      const principalById = new Map<string, Record<string, unknown>>();
      for (const item of withPrincipal) {
        const id = item.id as string | undefined;
        const principal = item.principal as
          | Record<string, unknown>
          | undefined;
        if (typeof id === "string" && principal) {
          principalById.set(id, principal);
        }
      }

      const raw: DirectoryRoleAssignment[] = [];
      for (const item of withRoleDef) {
        const id = item.id as string;
        const principal = principalById.get(id);
        const odataType = (principal?.["@odata.type"] as string) ?? "";

        let principalType: "user" | "group" | "servicePrincipal" = "user";
        if (odataType.includes("group")) principalType = "group";
        else if (odataType.includes("servicePrincipal"))
          principalType = "servicePrincipal";

        raw.push({
          id,
          roleDefinitionId: item.roleDefinitionId as string,
          roleDisplayName:
            (item.roleDefinition as Record<string, unknown>)?.displayName as
              | string
              | undefined,
          isBuiltInRole: (item.roleDefinition as Record<string, unknown>)?.isBuiltIn !== false,
          principalId: item.principalId as string,
          principalDisplayName: principal?.displayName as string | undefined,
          principalType,
          directoryScopeId: (item.directoryScopeId as string | undefined) ?? "/",
        });
      }

      // Enrich each assignment
      const enriched = raw.map((a) => {
        const managedGroup =
          a.principalType === "group" &&
          a.principalDisplayName != null &&
          isManagedGroup(a.principalDisplayName);

        let assignmentMethod: EnrichedRoleAssignment["assignmentMethod"];
        if (a.principalType === "servicePrincipal") {
          assignmentMethod = "service-principal";
        } else if (a.principalType === "group") {
          assignmentMethod = "via-group";
        } else {
          assignmentMethod = "direct-user";
        }

        return {
          ...a,
          isManagedGroup: managedGroup,
          assignmentMethod,
          isPimManaged: false, // This endpoint shows all; PIM status would need cross-referencing
        };
      });

      setUntiered(enriched);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch]);

  useEffect(() => {
    fetchAssignments();
  }, [fetchAssignments]);

  // The tier joins here, so a custom role's verdict arriving later needs no second read.
  const assignments = useMemo((): EnrichedRoleAssignment[] => {
    const tierOf = assignmentTierLookup(verdicts.data);
    return untiered.map((a) => ({ ...a, tier: tierOf(a) }));
  }, [untiered, verdicts.data]);

  const summary = useMemo(() => summarizeRoleAssignments(assignments), [assignments]);

  const { refetch: refetchVerdicts } = verdicts;
  const refetch = useCallback(async () => {
    await Promise.all([fetchAssignments(), refetchVerdicts()]);
  }, [fetchAssignments, refetchVerdicts]);

  // Built-in roles show at once; a custom role stays Unknown until its verdict is in.
  return { assignments, summary, isLoading, error, refetch };
}
