/**
 * Group-membership resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch and returns rows. The pure projection lives in
 * `lib/access/groupMemberships.ts`.
 *
 * DIRECT membership only, deliberately. The Entra plane's transitive read feeds
 * role attribution and must stay transitive; here the question is different —
 * which groups is this principal in whose effect no plane above enumerates? —
 * and nested membership would only add noise to that answer.
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { DIRECTORY_ROLE_READ_SCOPES } from "@/config/authConfig";
import { buildGroupMembershipRows } from "@/lib/access/groupMemberships";
import type { RawMemberGroup } from "@/lib/access/groupMemberships";
import { principalPath } from "@/lib/access/principal";
import type { AccessPrincipal, GroupMembership } from "@/types/access";

/**
 * Resolve the groups a principal is a DIRECT member of.
 *
 * Service principals answer the same navigation, but only ever with security
 * groups — they cannot be members of Microsoft 365 groups or of administrative
 * units.
 */
export async function resolveGroupMemberships(
  graphFetch: GraphFetchFn,
  principal: AccessPrincipal,
): Promise<GroupMembership[]> {
  const base = principalPath(principal.kind);
  const rawMemberOf = await fetchAllPages<RawMemberGroup>(
    graphFetch,
    `/${base}/${principal.id}/memberOf/microsoft.graph.group?$select=id,displayName,groupTypes,securityEnabled,isAssignableToRole,onPremisesSyncEnabled&$count=true`,
    DIRECTORY_ROLE_READ_SCOPES,
    { ConsistencyLevel: "eventual" },
  );
  return buildGroupMembershipRows(rawMemberOf);
}
