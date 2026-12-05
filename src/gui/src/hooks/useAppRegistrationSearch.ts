import { useDebouncedGraphSearch } from "@/hooks/useDebouncedGraphSearch";
import { APP_READ_SCOPES } from "@/config/authConfig";

/** A lightweight app registration candidate returned by the search */
export interface AppRegistrationCandidate {
  /** Object id (id) — used by /applications/{id} endpoints */
  id: string;
  /** Client id (appId) — the GUID stored in exclusion lists for matching */
  appId: string;
  displayName: string;
}

/** Raw Graph API shape for the /applications endpoint used here */
interface GraphApplicationSearchResult {
  id: string;
  appId: string;
  displayName: string;
}

/**
 * Debounced typeahead search for app registrations by display name.
 *
 * Uses Graph API's `$search` with mid-word matching so the admin can find
 * apps by typing any fragment of the name — `startsWith` would force them
 * to remember the exact prefix, which is a poor fit for typeahead UX.
 *
 * Minimum 2 characters before any request fires.
 */
export function useAppRegistrationSearch() {
  return useDebouncedGraphSearch<
    GraphApplicationSearchResult,
    AppRegistrationCandidate
  >({
    minChars: 2,
    scopes: APP_READ_SCOPES,
    endpoint: (query) =>
      `/applications?$search="displayName:${query}"` +
      `&$count=true` +
      `&$select=id,appId,displayName` +
      `&$top=15`,
    map: (apps) =>
      apps.map((a) => ({
        id: a.id,
        appId: a.appId,
        displayName: a.displayName,
      })),
  });
}
