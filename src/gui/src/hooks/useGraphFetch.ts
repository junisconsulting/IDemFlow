import { useCallback } from "react";
import { useTenantContext } from "@/contexts/TenantContext";
import {
  executeGraphFetch,
  type GraphFetchOptions,
} from "@/lib/graph/executeGraphFetch";

/**
 * Central Graph API fetch wrapper with MSAL token handling.
 * Every interactive Graph API call in the app flows through this hook.
 *
 * Multi-tenant aware — the call targets whichever tenant is currently
 * active (see TenantContext) and uses that tenant's own DELEGATED MSAL
 * token. All interactive Graph access is delegated: the signed-in
 * admin's own Entra role is the authorization boundary (Area A).
 * Unattended app-only access (Areas B/C) runs entirely in the backend
 * and never flows through this hook.
 *
 * The request mechanics live in `executeGraphFetch`, which modules that
 * already hold a resolved session call directly.
 *
 * - Handles both relative Graph endpoints and absolute @odata.nextLink URLs
 * - Throws GraphApiError on non-OK responses for consistent error handling
 */
export function useGraphFetch() {
  const { resolveActiveSession } = useTenantContext();

  const graphFetch = useCallback(
    async (endpoint: string, options?: GraphFetchOptions): Promise<Response> => {
      const session = await resolveActiveSession();
      return executeGraphFetch(session, endpoint, options);
    },
    [resolveActiveSession],
  );

  return graphFetch;
}
