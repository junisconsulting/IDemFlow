import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import {
  APP_READ_SCOPES,
  CA_READ_SCOPES,
  GROUP_READ_SCOPES,
  PIM_GROUP_READ_SCOPES,
  DIRECTORY_ROLE_READ_SCOPES,
} from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { findCaPolicyReferences } from "@/lib/groups/whereUsed";
import type { CaPolicy } from "@/types/conditionalAccess";
import type {
  GroupAppAssignment,
  GroupCaPolicyRef,
  GroupDirectoryRoleRef,
  GroupParentRef,
  GroupPimEligibilityRef,
  GroupWhereUsed,
  WhereUsedSection,
} from "@/types/groupWhereUsed";

// ── Raw Graph shapes ────────────────────────────────────────────────────

interface RawAppRoleAssignment {
  id: string;
  resourceId?: string | null;
  resourceDisplayName?: string | null;
}

interface RawRoleAssignment {
  id: string;
  directoryScopeId?: string | null;
  roleDefinition?: { displayName?: string | null } | null;
}

interface RawGroupEligibility {
  id: string;
  accessId?: string | null;
  principalId?: string | null;
  principal?: { displayName?: string | null } | null;
}

interface RawParentGroup {
  id: string;
  displayName?: string | null;
  groupTypes?: string[] | null;
  securityEnabled?: boolean | null;
}

/** Run one section loader, converting a failure into a section-level error
 *  so a missing consent degrades one panel section, never the whole panel. */
async function section<T>(
  load: () => Promise<T[]>
): Promise<WhereUsedSection<T>> {
  try {
    return { items: await load(), error: null };
  } catch (err) {
    return { items: [], error: getErrorMessage(err) };
  }
}

/**
 * Resolve the five "where used" sources for one group.
 *
 * CA policies have no reverse index, so the full policy list is fetched once
 * per tenant into its own cache entry (fetchQuery dedupes across expanded
 * rows) and matched client-side by the pure findCaPolicyReferences.
 */
async function fetchGroupWhereUsed(
  graphFetch: GraphFetchFn,
  queryClient: QueryClient,
  tenantKey: string,
  groupId: string
): Promise<GroupWhereUsed> {
  const [appAssignments, directoryRoles, pimEligibility, caPolicies, parentGroups] =
    await Promise.all([
      // Apps the group is assigned to — resourceDisplayName is inline on the
      // assignment, no second name-resolution pass needed.
      section<GroupAppAssignment>(async () => {
        const raw = await fetchAllPages<RawAppRoleAssignment>(
          graphFetch,
          `/groups/${groupId}/appRoleAssignments?$select=id,resourceId,resourceDisplayName&$top=999`,
          APP_READ_SCOPES
        );
        return raw.map((a) => ({
          id: a.id,
          resourceDisplayName: a.resourceDisplayName?.trim() || (a.resourceId ?? a.id),
          resourceId: a.resourceId ?? "",
        }));
      }),

      // Directory roles held by the group (role-assignable groups)
      section<GroupDirectoryRoleRef>(async () => {
        const raw = await fetchAllPages<RawRoleAssignment>(
          graphFetch,
          `/roleManagement/directory/roleAssignments?$filter=principalId eq '${groupId}'&$expand=roleDefinition`,
          DIRECTORY_ROLE_READ_SCOPES
        );
        return raw.map((r) => ({
          id: r.id,
          roleDisplayName: r.roleDefinition?.displayName?.trim() || r.id,
          directoryScopeId: r.directoryScopeId ?? null,
        }));
      }),

      // PIM for Groups: who is eligible for membership/ownership
      section<GroupPimEligibilityRef>(async () => {
        const raw = await fetchAllPages<RawGroupEligibility>(
          graphFetch,
          `/identityGovernance/privilegedAccess/group/eligibilitySchedules?$filter=groupId eq '${groupId}'&$expand=principal`,
          PIM_GROUP_READ_SCOPES
        );
        return raw.map((e) => ({
          id: e.id,
          accessId: e.accessId ?? "member",
          principalId: e.principalId ?? "",
          principalDisplayName: e.principal?.displayName ?? null,
        }));
      }),

      // Conditional Access policies referencing the group
      section<GroupCaPolicyRef>(async () => {
        const policies = await queryClient.fetchQuery({
          queryKey: ["caPoliciesRaw", tenantKey],
          queryFn: () =>
            fetchAllPages<CaPolicy>(
              graphFetch,
              "/identity/conditionalAccess/policies?$top=999",
              CA_READ_SCOPES
            ),
          staleTime: Infinity,
          gcTime: Infinity,
        });
        return findCaPolicyReferences(policies, groupId);
      }),

      // Direct parent groups (nesting)
      section<GroupParentRef>(async () => {
        const raw = await fetchAllPages<RawParentGroup>(
          graphFetch,
          `/groups/${groupId}/memberOf/microsoft.graph.group?$select=id,displayName,groupTypes,securityEnabled&$top=999`,
          GROUP_READ_SCOPES
        );
        return raw.map((g) => ({
          id: g.id,
          displayName: g.displayName?.trim() || g.id,
          category: g.groupTypes?.includes("Unified")
            ? ("m365" as const)
            : g.securityEnabled
              ? ("security" as const)
              : ("distribution" as const),
        }));
      }),
    ]);

  return { appAssignments, directoryRoles, pimEligibility, caPolicies, parentGroups };
}

/**
 * Hook for the on-demand "Where used" panel of one group. The panel only
 * mounts when its row is expanded — that mount is the lazy trigger; the
 * session cache makes re-expanding the same group free.
 */
export function useGroupWhereUsed(groupId: string): {
  data: GroupWhereUsed | undefined;
  isLoading: boolean;
  refetch: () => void;
} {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();

  const queryKey = useMemo(
    () => ["groupWhereUsed", tenantKey, groupId] as const,
    [tenantKey, groupId]
  );

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: () => fetchGroupWhereUsed(graphFetch, queryClient, tenantKey, groupId),
    staleTime: Infinity,
    gcTime: Infinity,
  });

  /** Re-run all sections (also drops the shared CA policy cache so a fixed
   *  consent is picked up). */
  const refetch = useCallback(() => {
    queryClient.removeQueries({ queryKey: ["caPoliciesRaw", tenantKey] });
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey, tenantKey]);

  return { data, isLoading, refetch };
}
