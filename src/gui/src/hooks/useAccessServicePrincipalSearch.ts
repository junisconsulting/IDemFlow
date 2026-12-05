import { useDebouncedGraphSearch } from "@/hooks/useDebouncedGraphSearch";
import { APP_READ_SCOPES } from "@/config/authConfig";
import type { AccessPrincipal } from "@/types/access";

/** The service-principal fields the picker needs to label a result. */
interface GraphServicePrincipalSearchResult {
  id: string;
  appId?: string;
  displayName?: string;
  servicePrincipalType?: string;
}

/**
 * Debounced search for ANY service principal, managed identities INCLUDED.
 *
 * Deliberately does NOT filter on `servicePrincipalType eq 'Application'` the
 * way the Enterprise Apps page does — that filter would drop every managed
 * identity, and those are half the point of analyzing non-human identities.
 *
 * `servicePrincipalType` is selected so the picker can badge the kind without a
 * second round-trip, and `appId` so two applications sharing a display name can
 * still be told apart (UX rule 1).
 */
export function useAccessServicePrincipalSearch() {
  return useDebouncedGraphSearch<
    GraphServicePrincipalSearchResult,
    AccessPrincipal
  >({
    minChars: 3,
    scopes: APP_READ_SCOPES,
    endpoint: (query) =>
      `/servicePrincipals?$search="displayName:${query}"` +
      `&$count=true` +
      `&$select=id,appId,displayName,servicePrincipalType` +
      `&$top=10`,
    map: (sps) =>
      sps.map((sp) => ({
        id: sp.id,
        displayName: sp.displayName ?? sp.appId ?? sp.id,
        appId: sp.appId,
        servicePrincipalType: sp.servicePrincipalType,
        // Managed identities are service principals underneath, but the
        // questions worth asking about them differ enough to warrant their own
        // kind — see PrincipalKind.
        kind:
          sp.servicePrincipalType === "ManagedIdentity"
            ? ("managedIdentity" as const)
            : ("servicePrincipal" as const),
      })),
  });
}
