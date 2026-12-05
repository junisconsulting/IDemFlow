import { useCallback } from "react";
import { useMsal } from "@azure/msal-react";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { noteRedirectScopes } from "@/lib/redirectFailure";

/**
 * Acquire a delegated Microsoft Graph access token for the signed-in admin.
 *
 * Used when the backend is configured in "delegated" auth mode: the
 * frontend acquires a user-context token via MSAL and forwards it on the
 * Authorization header so the Express server can call Graph as the admin
 * — this is the test-only alternative to Managed Identity / App
 * Registration that requires zero backend setup.
 *
 * The hook follows the same silent-first / redirect-fallback pattern as
 * useGraphFetch so the admin gets a consistent consent experience when
 * additional scopes are requested for the first time.
 */
export function useDelegatedToken() {
  const { instance } = useMsal();
  const account = useHomeAccount();

  return useCallback(
    async (scopes: string[]): Promise<string> => {
      if (!account) {
        throw new Error("Not signed in. Cannot acquire a delegated token.");
      }
      try {
        const result = await instance.acquireTokenSilent({ scopes, account });
        return result.accessToken;
      } catch (err) {
        if (err instanceof InteractionRequiredAuthError) {
          // Redirects the page — the caller will not see a resolved promise.
          noteRedirectScopes(scopes);
          await instance.acquireTokenRedirect({ scopes, account });
          throw new Error("Redirecting to Microsoft for additional consent...");
        }
        throw err;
      }
    },
    [instance, account]
  );
}
