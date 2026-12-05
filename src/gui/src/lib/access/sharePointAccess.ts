/**
 * Mapping for the Access Analyzer's SharePoint plane.
 *
 * THE CONSTRAINT THAT SHAPES THIS MODULE: SharePoint has no per-user reverse
 * index. There is no "which sites can this user open?" endpoint —
 * /sites/{id}/permissions returns only permissions granted to applications,
 * never to users. Answering it completely means enumerating every site in the
 * tenant and interrogating each one, which needs application permissions (the
 * delegated token this tool holds cannot call sites/getAllSites) and, for sites
 * the caller cannot read, temporarily making itself a site collection admin —
 * a write. This plane is read-only and on-demand, so it does neither.
 *
 * What IS answerable per user, and therefore all this plane claims:
 *   1. the tenant-wide SharePoint admin roles, already resolved by the Entra
 *      plane — free, no extra call,
 *   2. the sites connected to Microsoft 365 groups the user belongs to or owns.
 *      Microsoft maps group owners onto the site's Owners (Full Control) and
 *      group members onto Site Members (Edit), and both directions are
 *      reverse-indexed in Graph.
 *
 * THE MEMBERSHIP IS THE EVIDENCE, NOT THE SITE READ. Delegated Sites.Read.All
 * is granted "on behalf of the signed-in user", so it is intersected with the
 * ADMIN's own access — and a private group site's ACL contains only that
 * group's members. Global Administrator does not change this: Microsoft
 * documents that Global and SharePoint Administrators hold no automatic access
 * to every site (they can only GRANT themselves some, which is a write this
 * tool will not perform). Reading the site therefore fails with 403
 * accessDenied whenever the admin is not a member of the analyzed user's
 * group — the ordinary case when analyzing somebody else. Those rows are still
 * emitted, because the group membership already establishes the access; only
 * the site's display name and link degrade to the group's own name.
 *
 * NOT covered, and stated as such in the UI: directly granted site
 * permissions, classic SharePoint groups, broken inheritance, item-level
 * rights and sharing links. A user can hold any of those without appearing
 * here — so an empty section means "nothing found along the two paths above",
 * never "no SharePoint access".
 *
 * Kept pure: every rule here is decided without Graph, so it is testable.
 */

import type { AccessAssignment } from "@/types/access";

/**
 * Directory roles that carry SharePoint power over the whole tenant.
 *
 * Matched on role template id, not display name: the id is stable, while the
 * name is what Graph happens to return. Global Administrator is included
 * because it can make itself a SharePoint Administrator at will — reporting
 * only the latter would understate a GA's reach over every site.
 */
const TENANT_SHAREPOINT_ROLES = new Set([
  // SharePoint Administrator
  "f28a1f50-f6e7-4571-818b-6a12f2af6b6c",
  // Global Administrator
  "62e90394-69f5-4237-9190-012177145e10",
]);

/** The subset of a group this plane needs. */
export interface SharePointGroup {
  id: string;
  displayName?: string | null;
  groupTypes?: string[] | null;
}

/** The site connected to a Microsoft 365 group. */
export interface ConnectedSite {
  id: string;
  displayName?: string | null;
  webUrl?: string | null;
}

export interface SharePointInput {
  /** The already-resolved Entra plane — the admin rows are derived from it. */
  entra: AccessAssignment[];
  /** Groups the user is a (possibly nested) member of. */
  memberGroups: SharePointGroup[];
  /** Groups the user owns. Ownership is not membership in Entra, so this is a
   *  genuinely separate set — an owner who never joined would otherwise be
   *  missing, despite holding Full Control on the site. */
  ownedGroups: SharePointGroup[];
  /** Group id → its connected site, for the groups whose site could be READ. */
  siteByGroupId: Map<string, ConnectedSite>;
  /**
   * Groups whose site exists but the signed-in admin may not read (403
   * accessDenied). Delegated Sites.Read.All is intersected with the admin's own
   * access, and a private group site's ACL holds only its own members — so this
   * is the normal case when analyzing someone else's account, not an error.
   * The access is still real, so these groups get a row with the site name and
   * link degraded to the group's own name.
   */
  unreadableGroupIds: Set<string>;
}

/**
 * Only Microsoft 365 ("Unified") groups have a connected SharePoint site.
 * Security and distribution groups can be *granted* site permissions, but that
 * grant lives on the site and is not queryable per user — part of the gap.
 */
export function isUnifiedGroup(group: SharePointGroup): boolean {
  return group.groupTypes?.includes("Unified") ?? false;
}

/** Build every SharePoint row for one user: admin roles first, then sites. */
export function buildSharePointRows(input: SharePointInput): AccessAssignment[] {
  return [...adminRows(input.entra), ...siteRows(input)];
}

/**
 * Tenant-wide SharePoint power, carried over from the Entra plane.
 *
 * `state`, `via` and `tier` come from the source row on purpose: a
 * PIM-eligible SharePoint Administrator must read as *eligible* here too.
 * Rendering it as standing access would invent privilege the user does not
 * currently hold.
 *
 * Only tenant-scoped assignments qualify — an administrative-unit-scoped role
 * grants nothing across SharePoint.
 */
function adminRows(entra: AccessAssignment[]): AccessAssignment[] {
  return entra
    .filter(
      (a) =>
        a.scopeLevel === "tenant" &&
        TENANT_SHAREPOINT_ROLES.has(a.roleId.toLowerCase()),
    )
    .map((a) => ({
      ...a,
      key: `sharepoint-admin:${a.key}`,
      plane: "sharepoint" as const,
      scopeLevel: "tenant" as const,
      scopeId: "/",
    }));
}

/**
 * One row per group-connected site.
 *
 * Owner beats member: a user who both owns and belongs to the same group holds
 * Full Control, and emitting two rows for one site would double-count the
 * access in every count on the page.
 */
function siteRows(input: SharePointInput): AccessAssignment[] {
  const { memberGroups, ownedGroups, siteByGroupId, unreadableGroupIds } = input;

  // Owners are applied last so they overwrite the member entry for the same id.
  const byGroupId = new Map<string, { group: SharePointGroup; owner: boolean }>();
  for (const group of memberGroups) {
    if (isUnifiedGroup(group)) byGroupId.set(group.id, { group, owner: false });
  }
  for (const group of ownedGroups) {
    if (isUnifiedGroup(group)) byGroupId.set(group.id, { group, owner: true });
  }

  const rows: AccessAssignment[] = [];
  for (const [groupId, { group, owner }] of byGroupId) {
    const site = siteByGroupId.get(groupId);
    // Three outcomes, and only the last one drops the group:
    //   - site read     → full row, real site name and link,
    //   - 403 denied    → the site exists, so the ACCESS is real; only its name
    //                     and link fall back to the group's,
    //   - anything else → no provisioned site (404), and a row naming a site
    //                     that does not exist would be worse than no row.
    if (!site && !unreadableGroupIds.has(groupId)) continue;

    const groupName = group.displayName?.trim() || groupId;
    rows.push({
      key: `sharepoint-site:${groupId}`,
      plane: "sharepoint",
      roleId: owner ? "site-owner" : "site-member",
      roleName: owner ? "Site Owner (Full Control)" : "Site Member (Edit)",
      scopeLevel: "site",
      scopeId: site?.id ?? groupId,
      scopeName: site?.displayName?.trim() || groupName,
      scopeUrl: site?.webUrl ?? undefined,
      // Always indirect: the permission is held BY the group, which is exactly
      // what the Via column already renders.
      via: { kind: "group", groupId, groupName },
      // SharePoint site permissions have no PIM equivalent in this model.
      state: "active-permanent",
      // Site permissions have no tier in the tier data; the tenant admin rows carry the
      // tier the Entra plane assigned them.
      tier: null,
    });
  }

  return rows.sort((a, b) =>
    (a.scopeName ?? "").localeCompare(b.scopeName ?? ""),
  );
}
