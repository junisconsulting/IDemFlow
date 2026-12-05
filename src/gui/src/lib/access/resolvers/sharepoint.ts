/**
 * SharePoint resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch and returns rows. The rules that decide which
 * sites a user reaches — and why those are the only two reverse-indexed
 * sources a per-user, read-only lookup can have — are pure and live in
 * `lib/access/sharePointAccess.ts`.
 */

import type { GraphFetchFn } from "@/lib/graphHelpers";
import { SHAREPOINT_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import {
  buildSharePointRows,
  isUnifiedGroup,
} from "@/lib/access/sharePointAccess";
import type {
  ConnectedSite,
  SharePointGroup,
} from "@/lib/access/sharePointAccess";
import type { AccessAssignment } from "@/types/access";

/**
 * Resolve the SharePoint access a user holds.
 *
 * Two sources, both reverse-indexed — see lib/access/sharePointAccess.ts for
 * why those are the only two a per-user, read-only lookup can have:
 *   - the tenant-wide SharePoint admin roles, taken from the already-resolved
 *     Entra plane at no API cost,
 *   - the site behind every Microsoft 365 group the user belongs to or owns.
 *
 * Membership and ownership are separate sets in Entra — an owner is not
 * implicitly a member — so both are passed in, and only the Unified groups of
 * either need a site lookup.
 */
export async function resolveSharePointAccess(
  graphFetch: GraphFetchFn,
  entra: AccessAssignment[],
  memberGroups: SharePointGroup[],
  ownedGroups: SharePointGroup[],
): Promise<AccessAssignment[]> {
  const unifiedIds = [
    ...new Set(
      [...memberGroups, ...ownedGroups].filter(isUnifiedGroup).map((g) => g.id),
    ),
  ];

  // Graph has no bulk "sites of these groups" read, so it is one call per
  // group — chunked the same way annotateAppPrivilege chunks its principals.
  //
  // This lookup is ENRICHMENT, not evidence. That the analyzed user belongs to
  // a Microsoft 365 group is already established; Microsoft's documented
  // mapping (owner → Full Control, member → Edit) is what proves the access.
  // The call only adds the site's real name and URL, so a group whose site
  // cannot be read must still produce a row.
  const siteByGroupId = new Map<string, ConnectedSite>();
  const unreadableGroupIds = new Set<string>();

  for (let i = 0; i < unifiedIds.length; i += 20) {
    const batch = unifiedIds.slice(i, i + 20);
    await Promise.all(
      batch.map(async (groupId) => {
        try {
          const res = await graphFetch(
            `/groups/${groupId}/sites/root?$select=id,displayName,webUrl`,
            { scopes: SHAREPOINT_READ_SCOPES },
          );
          siteByGroupId.set(groupId, (await res.json()) as ConnectedSite);
        } catch (err) {
          const isGraph = err instanceof GraphApiError;
          const code = isGraph ? err.body?.error?.code : undefined;
          // 403 accessDenied is the NORMAL case when analyzing someone else:
          // delegated Sites.Read.All is intersected with the SIGNED-IN admin's
          // own access ("on behalf of the signed-in user"), and a private group
          // site's ACL holds only its own members. Not even Global
          // Administrator is implicitly on that ACL. The site demonstrably
          // exists — a 403 says "exists but denied" — so the row is kept and
          // only its name/link degrade to the group's.
          if (isGraph && err.status === 403 && code === "accessDenied") {
            unreadableGroupIds.add(groupId);
            return;
          }
          // Any OTHER 403 is a real permission problem (e.g. Sites.Read.All
          // never consented, which fails identically for every group) and must
          // surface as a plane-level note rather than hide behind fallbacks.
          if (isGraph && err.status === 403) throw err;
          // Anything else (usually 404: no provisioned site) drops this group.
        }
      }),
    );
  }

  return buildSharePointRows({
    entra,
    memberGroups,
    ownedGroups,
    siteByGroupId,
    unreadableGroupIds,
  });
}

/** Map a SharePoint resolution failure to an actionable, plain-language note. */
export function mapSharePointError(err: unknown): string {
  // Only a 403 that is NOT accessDenied reaches this point — the per-group
  // "you are not a member of this group" case is handled by falling back to
  // the group name, not by failing the plane. So this really is the app
  // permission, not the admin's own site access.
  if (err instanceof GraphApiError && err.status === 403)
    return "No permission to read SharePoint sites — the app registration needs the Sites.Read.All permission with admin consent.";
  return `Couldn't load SharePoint access: ${getErrorMessage(err)}`;
}
