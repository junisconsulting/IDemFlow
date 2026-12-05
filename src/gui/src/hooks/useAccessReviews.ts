import { useState, useCallback, useEffect } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { ACCESS_REVIEW_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { notifyGraphRefusal } from "@/lib/graphErrorToast";
import type { AccessReviewDefinition } from "@/types/accessReview";

interface AccessReviewsResult {
  /** All access review definitions in the tenant */
  definitions: AccessReviewDefinition[];
  /** Whether the initial fetch is in progress */
  isLoading: boolean;
  /** Error message from the last failed operation */
  error: string | null;
  /** Re-fetch definitions from Graph API */
  refetch: () => Promise<void>;
  /** Create a new access review definition — returns the created definition */
  createDefinition: (body: Record<string, unknown>) => Promise<AccessReviewDefinition>;
  /** Delete an access review definition by ID */
  deleteDefinition: (id: string) => Promise<void>;
}

/**
 * Hook for managing Entra ID Access Review schedule definitions.
 * Uses the Identity Governance Access Reviews API:
 * - GET  /identityGovernance/accessReviews/definitions
 * - POST /identityGovernance/accessReviews/definitions
 * - DELETE /identityGovernance/accessReviews/definitions/{id}
 */
export function useAccessReviews(): AccessReviewsResult {
  const [definitions, setDefinitions] = useState<AccessReviewDefinition[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();

  /** Fetch all access review definitions from Graph API */
  const fetchDefinitions = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      // Access Reviews API allows max $top=100, so paginate via @odata.nextLink
      let url: string = "/identityGovernance/accessReviews/definitions?$top=100";
      const allDefs: AccessReviewDefinition[] = [];
      while (url) {
        const response = await graphFetch(url, { scopes: ACCESS_REVIEW_SCOPES });
        const data = await response.json();
        allDefs.push(...(data.value ?? []));
        url = data["@odata.nextLink"] ?? "";
      }
      setDefinitions(allDefs);
    } catch (err) {
      // This hook predates TanStack Query, so its failure never reaches
      // the global QueryCache handler. Several call sites do not render
      // `error` at all, which made a refused read look like an empty page.
      notifyGraphRefusal(err);
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch]);

  useEffect(() => {
    fetchDefinitions();
  }, [fetchDefinitions]);

  /** Create a new access review schedule definition */
  const createDefinition = useCallback(
    async (body: Record<string, unknown>): Promise<AccessReviewDefinition> => {
      const response = await graphFetch(
        "/identityGovernance/accessReviews/definitions",
        {
          method: "POST",
          body: JSON.stringify(body),
          scopes: ACCESS_REVIEW_SCOPES,
        }
      );
      const created: AccessReviewDefinition = await response.json();
      setDefinitions((prev) => [...prev, created]);
      return created;
    },
    [graphFetch]
  );

  /** Delete an access review schedule definition */
  const deleteDefinition = useCallback(
    async (id: string): Promise<void> => {
      await graphFetch(
        `/identityGovernance/accessReviews/definitions/${id}`,
        {
          method: "DELETE",
          scopes: ACCESS_REVIEW_SCOPES,
        }
      );
      setDefinitions((prev) => prev.filter((d) => d.id !== id));
    },
    [graphFetch]
  );

  return {
    definitions,
    isLoading,
    error,
    refetch: fetchDefinitions,
    createDefinition,
    deleteDefinition,
  };
}
