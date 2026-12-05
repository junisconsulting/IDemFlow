import { useState, useCallback, useEffect, useMemo } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { CA_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import type { CaPolicy, CaPolicySummary } from "@/types/conditionalAccess";

/** Max CA policies per tenant (Entra ID hard limit) */
const CA_POLICY_BUDGET = 195;

interface ConditionalAccessResult {
  /** All CA policies in the tenant */
  policies: CaPolicy[];
  /** Summary statistics */
  summary: CaPolicySummary;
  /** Whether the fetch is in progress */
  isLoading: boolean;
  /** Error message */
  error: string | null;
  /** Re-fetch policies */
  refetch: () => Promise<void>;
}

/**
 * Hook for fetching all Conditional Access policies from the tenant.
 * Computes summary statistics including the 195-policy budget usage.
 *
 * Uses GET /identity/conditionalAccess/policies
 * Scope: Policy.Read.All
 */
export function useConditionalAccessPolicies(): ConditionalAccessResult {
  const [policies, setPolicies] = useState<CaPolicy[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();

  const fetchPolicies = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const allPolicies: CaPolicy[] = [];
      let url: string | null =
        "/identity/conditionalAccess/policies?$top=999";

      while (url) {
        const response = await graphFetch(url, {
          scopes: CA_READ_SCOPES,
        });
        const data = await response.json();
        allPolicies.push(...(data.value ?? []));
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

  /** Compute summary statistics */
  const summary = useMemo((): CaPolicySummary => {
    const enforced = policies.filter((p) => p.state === "enabled").length;
    const reportOnly = policies.filter(
      (p) => p.state === "enabledForReportingButNotEnforced"
    ).length;
    const disabled = policies.filter((p) => p.state === "disabled").length;

    return {
      total: policies.length,
      enforced,
      reportOnly,
      disabled,
      budgetUsed: policies.length,
      budgetRemaining: CA_POLICY_BUDGET - policies.length,
    };
  }, [policies]);

  return { policies, summary, isLoading, error, refetch: fetchPolicies };
}
