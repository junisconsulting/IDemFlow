import { useState, useCallback, useEffect } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { PIM_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { buildPimRolePolicy } from "@/lib/eam/pimPolicyParser";
import type { PimRolePolicy } from "@/types/pim";

interface PimPoliciesResult {
  /** Parsed PIM role policies with activation/assignment settings */
  policies: PimRolePolicy[];
  /** Whether the fetch is in progress */
  isLoading: boolean;
  /** Error message */
  error: string | null;
  /** Re-fetch policies */
  refetch: () => Promise<void>;
}

/**
 * Hook for fetching PIM role management policy settings.
 *
 * Uses GET /policies/roleManagementPolicies to retrieve the activation
 * and assignment rules for each directory role. These are compared against
 * the tier PIM targets in TIER_PIM_CONFIG.
 *
 * Parsing of the polymorphic `rules` array lives in
 * lib/eam/pimPolicyParser.ts and is shared with the engine's
 * aggregate-tier-compliance verifier.
 */
export function usePimPolicies(): PimPoliciesResult {
  const [policies, setPolicies] = useState<PimRolePolicy[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();

  const fetchPolicies = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const allPolicies: PimRolePolicy[] = [];
      // Microsoft Graph requires $filter on `scopeId` and `scopeType`
      // for this endpoint — without it the response is `MissingProvider:
      // The provider is missing` because Graph cannot route the query
      // to a specific PIM provider (Microsoft Entra roles vs Groups).
      // For tenant-scope Microsoft Entra role management policies, the
      // canonical pair is `scopeId='/'` and `scopeType='Directory'`
      // (Example 2 in Microsoft Learn). $top is not supported on this
      // endpoint either; pagination via @odata.nextLink handles size.
      let url: string | null =
        "/policies/roleManagementPolicies?$filter=scopeId eq '/' and scopeType eq 'Directory'&$expand=rules";

      while (url) {
        const response = await graphFetch(url, { scopes: PIM_READ_SCOPES });
        const data = await response.json();

        for (const policy of (data.value ?? []) as Record<string, unknown>[]) {
          allPolicies.push(buildPimRolePolicy(policy));
        }

        url = data["@odata.nextLink"] ?? null;
      }

      setPolicies(allPolicies);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch]);

  useEffect(() => {
    fetchPolicies();
  }, [fetchPolicies]);

  return { policies, isLoading, error, refetch: fetchPolicies };
}
