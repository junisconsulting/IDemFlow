/**
 * Split the Exchange plane's rows into the ones an admin *explicitly* set and
 * the ones they only hold because a directory role auto-maps into an Exchange
 * role group.
 *
 * Global Administrator and Exchange Administrator are both auto-populated into
 * the built-in "Organization Management" role group, which expands into ~40
 * management-role rows — every one labelled "via Organization Management". That
 * flood buries the genuinely-explicit Exchange assignments and reads like 40
 * permissions someone set by hand. So when the user holds one of those two
 * directory roles, we lift the Organization Management rows out of the table
 * and summarise them in a single banner instead.
 *
 * shortcut: the raw Exchange row carries NO signal distinguishing "inherited
 * via the directory role" from "explicitly added to Organization Management" —
 * matching the role-group name is the only lever EXO gives us. The Entra-plane
 * gate (does the user actually hold Global/Exchange Admin?) is what makes it
 * precise: a non-admin who was genuinely added to Organization Management keeps
 * their rows, because the gate does not fire. A user who holds Global/Exchange
 * Admin AND is separately an explicit member cannot be told apart (would need
 * Get-RoleGroupMember) and is collapsed too — documented ceiling.
 *
 * Kept pure: no network call, so it is testable.
 */

import type {
  AccessAssignment,
  ExchangeInheritedSummary,
} from "@/types/access";

/** The Exchange role group both directory roles below auto-map into. */
const ORG_MGMT_ROLE_GROUP = "Organization Management";

/**
 * Directory roles that auto-populate the "Organization Management" role group.
 * The key is the well-known role-template GUID, which is exactly what an Entra
 * row's `roleId` carries for a built-in directory role; the value is the name
 * shown in the summary banner.
 */
const ORG_MGMT_DIRECTORY_ROLES: Record<string, string> = {
  "62e90394-69f5-4237-9190-012177145e10": "Global Administrator",
  "29232cdf-9323-42fd-ade2-1d097af3e4de": "Exchange Administrator",
};

/** True when the row is an Organization Management membership (any role). */
function isOrgMgmtRow(row: AccessAssignment): boolean {
  return row.via.kind === "group" && row.via.groupName === ORG_MGMT_ROLE_GROUP;
}

/**
 * Partition the Exchange rows into explicit assignments (kept in the table) and
 * a summary of the Organization Management rows inherited via a directory role.
 * Returns `inherited: null` (and every row as explicit) unless the user both
 * holds Global/Exchange Admin AND actually has Organization Management rows.
 */
export function splitInheritedExchangeRoles(
  exchange: AccessAssignment[],
  entra: AccessAssignment[],
): { explicit: AccessAssignment[]; inherited: ExchangeInheritedSummary | null } {
  // Which of the auto-mapping directory roles the user holds, by display name.
  const directoryRoles = [
    ...new Set(
      entra
        .map((a) => ORG_MGMT_DIRECTORY_ROLES[a.roleId.toLowerCase()])
        .filter((name): name is string => Boolean(name)),
    ),
  ];
  if (directoryRoles.length === 0) return { explicit: exchange, inherited: null };

  const explicit = exchange.filter((row) => !isOrgMgmtRow(row));
  const roleCount = exchange.length - explicit.length;
  if (roleCount === 0) return { explicit: exchange, inherited: null };

  return {
    explicit,
    inherited: { roleGroup: ORG_MGMT_ROLE_GROUP, directoryRoles, roleCount },
  };
}
