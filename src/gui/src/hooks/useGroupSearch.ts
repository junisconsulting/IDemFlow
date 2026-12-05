import { useDebouncedGraphSearch } from "@/hooks/useDebouncedGraphSearch";
import { GROUP_READ_SCOPES } from "@/config/authConfig";
import type { AdminAccountGroup } from "@/types/adminAccountUser";

/** Raw group shape from Graph for the search dropdown */
interface GraphGroupResult {
  id: string;
  displayName: string;
}

/**
 * Graph endpoint behind the group search. $search on displayName, restricted
 * to security groups (securityEnabled, not mail-enabled) whose members can be
 * assigned from the cloud at all: dynamic groups (membership comes from their
 * rule) and on-premises-synced groups (membership is mastered in AD) are left
 * out, since adding a member to either is always refused. Role-assignable
 * groups stay listed on purpose: adding to them works, it just needs more than
 * GROUP_WRITE_SCOPES, so the create reports a warning. `ne true` keeps the
 * cloud groups, whose onPremisesSyncEnabled is null. `not …/any()` needs the
 * advanced-query pipeline (ConsistencyLevel: eventual + $count), which the
 * search sends anyway. Exported so the integration suite pins this exact shape.
 */
export function groupSearchEndpoint(query: string): string {
  return (
    `/groups?$search="displayName:${query}"` +
    `&$count=true` +
    `&$filter=securityEnabled eq true and mailEnabled eq false` +
    ` and not groupTypes/any(c:c eq 'DynamicMembership')` +
    ` and onPremisesSyncEnabled ne true` +
    `&$select=id,displayName` +
    `&$orderby=displayName` +
    `&$top=10`
  );
}

/**
 * Debounced search for security groups, used to pick the groups a new admin
 * account is added to (typically one whose Conditional Access policy enforces
 * security-info registration). Minimum 3 characters.
 */
export function useGroupSearch() {
  return useDebouncedGraphSearch<GraphGroupResult, AdminAccountGroup>({
    minChars: 3,
    scopes: GROUP_READ_SCOPES,
    endpoint: groupSearchEndpoint,
    map: (groups) =>
      groups.map((g) => ({ id: g.id, displayName: g.displayName })),
  });
}
