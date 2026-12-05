import { useDebouncedGraphSearch } from "@/hooks/useDebouncedGraphSearch";

/** A user candidate returned by the owner search */
export interface OwnerCandidate {
  id: string;
  displayName: string;
  userPrincipalName: string;
  mail: string | null;
  /** Alternate addresses — where a mailbox-less admin account's mail goes. */
  otherMails?: string[];
}

/** Raw Graph API shape for the `/users` endpoint used here */
interface GraphUserSearchResult {
  id: string;
  displayName: string;
  userPrincipalName: string;
  mail?: string | null;
  otherMails?: string[];
  accountEnabled?: boolean;
}

/**
 * Debounced typeahead search for users who can be assigned as app owners.
 *
 * Unlike `useUserSearch` (which is tailored for admin-account manager
 * selection and excludes admin accounts), this hook is deliberately
 * permissive: any enabled user in the tenant is a valid owner candidate,
 * including admin and service accounts. Guests are filtered out because
 * cross-tenant owners are a governance smell — but that can be relaxed
 * later if needed.
 *
 * Minimum 2 characters required before searching.
 */
export function useOwnerSearch() {
  return useDebouncedGraphSearch<GraphUserSearchResult, OwnerCandidate>({
    minChars: 2,
    // $search matches tokens inside the field value (mid-word matching),
    // which feels closer to "as I type" UX than startsWith().
    endpoint: (query) =>
      `/users?$search="displayName:${query}" OR "userPrincipalName:${query}" OR "mail:${query}"` +
      `&$count=true` +
      `&$filter=accountEnabled eq true and userType eq 'Member'` +
      `&$select=id,displayName,userPrincipalName,mail,otherMails,accountEnabled` +
      `&$orderby=displayName` +
      `&$top=15`,
    map: (users) =>
      users.map((u) => ({
        id: u.id,
        displayName: u.displayName,
        userPrincipalName: u.userPrincipalName,
        mail: u.mail ?? null,
        otherMails: u.otherMails ?? [],
      })),
  });
}
