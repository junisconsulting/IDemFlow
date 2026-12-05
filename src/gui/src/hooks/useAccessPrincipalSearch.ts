import { useAccessUserSearch } from "@/hooks/useAccessUserSearch";
import { useAccessServicePrincipalSearch } from "@/hooks/useAccessServicePrincipalSearch";
import type { AccessPrincipal } from "@/types/access";

/**
 * One combobox, every principal: users, service principals and managed
 * identities.
 *
 * Graph cannot `$search` across `/users` and `/servicePrincipals` in a single
 * request, so both searches run side by side and their results are merged
 * here.
 *
 * Both hooks are called unconditionally on every render (rules of hooks), and
 * `useDebouncedGraphSearch` is not touched: giving it a multi-endpoint mode
 * would change a module five other hooks depend on for one caller's benefit.
 * Debounce, minimum length, the `ConsistencyLevel: eventual` header and the
 * silent-error behaviour all come along twice, for free.
 *
 * Each half caps itself at ten results, so a common word cannot let Microsoft's
 * own first-party service principals crowd the user matches out entirely.
 */
export function useAccessPrincipalSearch() {
  const users = useAccessUserSearch();
  const servicePrincipals = useAccessServicePrincipalSearch();

  return {
    setQuery: (query: string) => {
      users.setQuery(query);
      servicePrincipals.setQuery(query);
    },
    results: [...users.results, ...servicePrincipals.results].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    ) as AccessPrincipal[],
    // Either half still running means the list is still growing; showing
    // partial results as if they were final invites the admin to conclude
    // "not found" too early.
    isSearching: users.isSearching || servicePrincipals.isSearching,
  };
}
