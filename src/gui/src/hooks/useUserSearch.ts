import { useDebouncedGraphSearch } from "@/hooks/useDebouncedGraphSearch";
import { useAdminAccountSuffixes } from "@/hooks/useNamingConvention";
import type { ManagerInfo } from "@/types/adminAccountUser";
import type { GraphUser } from "@/types/graph";

/**
 * Debounced search for Office users (excluding admin accounts) to use as
 * manager selection.
 *
 * Admin accounts are filtered out client-side using the tenant-configured
 * suffix list — all suffixes are excluded, not just the primary one, so a
 * legacy `_adm` account isn't picked as the manager of a new `_admin`
 * account. While the instance's suffixes are unread it offers nobody rather
 * than filter by the shipped "_admin" default; its caller holds the search box
 * meanwhile.
 *
 * Uses $search on the display name, the sign-in name and the mail address, so
 * "jane.doe" finds Jane Doe (an OR across the three answers 200, DEV 2026-12-04).
 * Minimum 3 characters required before searching.
 */
export function useUserSearch() {
  const adminAccountSuffixes = useAdminAccountSuffixes();

  return useDebouncedGraphSearch<GraphUser, ManagerInfo>({
    minChars: 3,
    endpoint: (query) =>
      `/users?$search="displayName:${query}" OR "userPrincipalName:${query}" OR "mail:${query}"` +
      `&$count=true` +
      `&$filter=accountEnabled eq true` +
      `&$select=id,displayName,userPrincipalName,accountEnabled,mail,givenName,surname` +
      `&$orderby=displayName` +
      `&$top=10`,
    // Filter out admin accounts — we only want regular Office users as managers
    map: (users) =>
      !adminAccountSuffixes ? [] : users
        .filter((user) => {
          const upn = user.userPrincipalName.toLowerCase();
          return !adminAccountSuffixes.some((suffix) =>
            upn.includes(`${suffix.toLowerCase()}@`),
          );
        })
        .map((user) => ({
          id: user.id,
          displayName: user.displayName,
          userPrincipalName: user.userPrincipalName,
          accountEnabled: user.accountEnabled,
          mail: user.mail ?? null,
          givenName: user.givenName ?? null,
          surname: user.surname ?? null,
        })),
    deps: [adminAccountSuffixes],
  });
}
