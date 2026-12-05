import { useQuery } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { DIRECTORY_OBJECT_LOOKUP_SCOPES } from "@/config/authConfig";
import { isGuid } from "@/lib/guid";

/**
 * Resolve directory object ids to display names in one batch.
 *
 * Conditional Access policies reference users, groups, applications and
 * roles by GUID and nothing else. Rendering those raw would break the
 * product's first UX rule, and it makes a finding useless in practice —
 * "this policy does not exclude <a raw GUID>" tells an admin nothing they
 * can act on without a second browser tab.
 *
 * `POST /directoryObjects/getByIds` answers for mixed object types in a
 * single request, which is why it is used here rather than one GET per
 * id. Unresolvable ids are simply absent from the map; every caller
 * falls back to showing the raw id, because a dropped row would read as
 * "nothing is excluded" — the opposite of the truth.
 */

/** Graph's documented ceiling for one getByIds request. */
const BATCH_SIZE = 1000;

interface DirectoryObject {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
  "@odata.type"?: string;
}

/** Resolved label plus the object kind, which the UI shows as context. */
export interface DirectoryObjectName {
  displayName: string;
  /** "user", "group", "servicePrincipal", … — derived from @odata.type */
  kind: string;
}

function kindOf(object: DirectoryObject): string {
  const type = object["@odata.type"] ?? "";
  return type.replace("#microsoft.graph.", "") || "object";
}

/**
 * Map of id → name for the given ids. Ids are sorted into the query key
 * so the same set in a different order hits the same cache entry.
 *
 * Only GUIDs are sent. One keyword value in the batch ("GuestsOrExternalUsers",
 * "All" — Conditional Access keeps them in the same arrays as user ids) makes
 * Graph reject the WHOLE request with `400 Invalid GUID` (verified live
 * 2026-09-28), which turned every name on the page back into a GUID.
 */
export function useDirectoryObjectNames(ids: readonly string[]) {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  const unique = [...new Set(ids)].filter(isGuid).sort();

  const query = useQuery({
    queryKey: ["directoryObjectNames", tenantKey, unique],
    enabled: unique.length > 0,
    // Display names change rarely and this only ever labels findings.
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const resolved = new Map<string, DirectoryObjectName>();
      for (let i = 0; i < unique.length; i += BATCH_SIZE) {
        const batch = unique.slice(i, i + BATCH_SIZE);
        const response = await graphFetch("/directoryObjects/getByIds", {
          method: "POST",
          // POST only because the id list is long — a read, safe to repeat
          retryThrottled: true,
          scopes: DIRECTORY_OBJECT_LOOKUP_SCOPES,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: batch }),
        });
        const data = (await response.json()) as { value?: DirectoryObject[] };
        for (const object of data.value ?? []) {
          resolved.set(object.id, {
            displayName:
              object.userPrincipalName ?? object.displayName ?? object.id,
            kind: kindOf(object),
          });
        }
      }
      return resolved;
    },
  });

  return {
    names: query.data ?? new Map<string, DirectoryObjectName>(),
    isLoading: query.isLoading,
  };
}
