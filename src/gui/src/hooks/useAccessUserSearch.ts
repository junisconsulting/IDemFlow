import { useDebouncedGraphSearch } from "@/hooks/useDebouncedGraphSearch";
import type { GraphUser } from "@/types/graph";
import type { AccessPrincipal } from "@/types/access";

/**
 * Debounced search for ANY directory user, admin accounts INCLUDED.
 *
 * Unlike useUserSearch (which filters out `_admin`-style admin accounts,
 * because it backs manager selection), the Access Explorer must be able to
 * inspect exactly those admin accounts — they are the whole point of a
 * per-user privilege review. So no suffix filtering here.
 *
 * Uses $search on the display name, the sign-in name and the mail address; minimum 3
 * characters before a request fires.
 */
export function useAccessUserSearch() {
  return useDebouncedGraphSearch<GraphUser, AccessPrincipal>({
    minChars: 3,
    endpoint: (query) =>
      `/users?$search="displayName:${query}" OR "userPrincipalName:${query}" OR "mail:${query}"` +
      `&$count=true` +
      `&$select=id,displayName,userPrincipalName` +
      `&$orderby=displayName` +
      `&$top=10`,
    map: (users) =>
      users.map((user) => ({
        id: user.id,
        displayName: user.displayName,
        userPrincipalName: user.userPrincipalName,
        kind: "user" as const,
      })),
  });
}
