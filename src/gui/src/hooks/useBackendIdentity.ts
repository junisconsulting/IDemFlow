import { useQuery } from "@tanstack/react-query";
import { adminFetch } from "@/lib/adminApi";
import type { BackendAuthMode } from "@/contexts/SettingsContext";

/** What GET /api/backend-identity reports about the backend's own token */
export interface BackendIdentityStatus {
  mode: BackendAuthMode;
  /** null in `delegated` / `none` mode: there is no backend identity */
  identity: {
    /** Client ID the token was issued to (the managed identity's for MI) */
    appId: string | null;
    tenantId: string | null;
    /** Microsoft Graph application permissions the token carries */
    roles: string[];
  } | null;
}

/**
 * The application permissions the backend identity holds right now, read
 * by the backend from a freshly acquired app-only token. Keyed on the
 * configured mode and client IDs so switching the identity in Settings
 * re-reads instead of showing the previous identity's permissions.
 */
export function useBackendIdentity(configKey: readonly string[]) {
  return useQuery({
    queryKey: ["backendIdentity", ...configKey],
    queryFn: async (): Promise<BackendIdentityStatus> => {
      const res = await adminFetch("/api/backend-identity");
      const body = (await res.json().catch(() => ({}))) as Partial<BackendIdentityStatus> & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || `The backend answered HTTP ${res.status}.`);
      }
      return body as BackendIdentityStatus;
    },
    staleTime: 60_000,
  });
}
