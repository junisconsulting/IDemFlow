/**
 * What an application can reach in SharePoint, derived from the app roles the
 * analyzer has already read.
 *
 * SharePoint has no reverse lookup for applications. The user plane's two
 * sources — the tenant-wide admin roles and the sites behind Microsoft 365
 * groups — are both closed to a service principal: it cannot be a member of a
 * Microsoft 365 group, and `Sites.Selected` grants cannot be enumerated at all
 * (`/sites/{id}/permissions` needs `Sites.FullControl.All`, i.e. write access to
 * every site and every OneDrive in the tenant, and Microsoft documents no
 * lower-privileged alternative — so IDemFlow does not request it).
 *
 * What is left is the honest answer, and for most applications it is the
 * COMPLETE one: an app holding `Sites.ReadWrite.All` reaches every site, and
 * enumerating them would add nothing. This module states that in the language
 * the target user speaks — identity admins, not Graph developers.
 *
 * Kept pure: no network call, and no new Graph read anywhere behind it.
 */

import type { AppPermissionGrant } from "@/types/access";

/** One plain-language statement of what a SharePoint-relevant app role grants. */
export interface SharePointReach {
  permission: string;
  reach: string;
}

/**
 * The SharePoint-relevant app roles, most consequential first.
 *
 * Order is the output order — an admin reading this wants "full control of
 * everything" at the top, not alphabetically between Files and Sites. Only
 * permissions on this list are reported: a role whose name we do not know gets
 * no invented claim about what it reaches.
 *
 * Both `Sites.Selected` app roles are covered without naming their resources,
 * because matching happens on the permission NAME: one is published by
 * Microsoft Graph, the other by Office 365 SharePoint Online (which is what
 * PnP/CSOM tooling grants), and missing the second would under-report.
 */
const REACH_BY_PERMISSION: SharePointReach[] = [
  {
    permission: "Sites.FullControl.All",
    reach: "Full control of every site collection in the tenant.",
  },
  {
    permission: "Sites.ReadWrite.All",
    reach: "Write access to every site in the tenant.",
  },
  {
    permission: "Sites.Manage.All",
    reach: "Create and manage lists and libraries on every site.",
  },
  {
    permission: "Sites.Read.All",
    reach: "Read access to every site in the tenant.",
  },
  {
    permission: "Sites.Selected",
    reach:
      "Only the sites an admin granted explicitly — which ones cannot be retrieved.",
  },
  {
    permission: "Files.ReadWrite.All",
    reach:
      "Write access to files across all sites, including every user's OneDrive.",
  },
  {
    permission: "Files.Read.All",
    reach:
      "Read access to files across all sites, including every user's OneDrive.",
  },
];

/**
 * The SharePoint reach of one principal's APPLICATION permissions.
 *
 * Delegated grants are excluded on purpose: a delegated permission never
 * exceeds the signed-in user's own SharePoint rights, so "reaches every site"
 * would be false for one. Deduped by permission name — the same permission
 * granted on two resource applications reaches the same thing, and two
 * identical sentences would read as two grants.
 */
export function sharePointReachFromPermissions(
  appPermissions: AppPermissionGrant[],
): SharePointReach[] {
  const held = new Set(
    appPermissions
      .filter((p) => p.permissionType === "application")
      .map((p) => p.permission),
  );
  return REACH_BY_PERMISSION.filter((r) => held.has(r.permission));
}
