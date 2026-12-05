/**
 * Mapping for Exchange Online APPLICATION RBAC — the role assignments Exchange
 * grants to a service principal, as opposed to the management roles a human
 * admin holds.
 *
 * A different permission system from the user Exchange plane, reached through a
 * different API. The user plane calls Get-ManagementRoleAssignment through the
 * admin-API relay by UPN; this one is a documented Microsoft Graph beta reverse
 * index: /roleManagement/exchange/roleAssignments filtered on a path-prefixed
 * principalId. `Get-ManagementRoleAssignment` cannot answer it at all — it has
 * no -App parameter and its -RoleAssigneeType has no ServicePrincipal value, so
 * the PowerShell route would mean listing every assignment in the tenant and
 * filtering client-side.
 *
 * Kept pure: every rule is decided without a network call, so it is testable.
 */

import type {
  AccessAssignment,
  AccessScopeLevel,
} from "@/types/access";

/** One raw assignment from /beta/roleManagement/exchange/roleAssignments. */
export interface RawExchangeAppRoleAssignment {
  id: string;
  /** Path-prefixed, e.g. "/ServicePrincipals/{objectId}" — never a bare GUID. */
  principalId?: string | null;
  roleDefinitionId: string;
  /** "/" (organization), "/AdministrativeUnits/{id}" or "/Users/{id}". */
  directoryScopeId?: string | null;
  /** Set instead of directoryScopeId when the assignment uses a custom scope. */
  appScopeId?: string | null;
}

/**
 * What the composite Exchange application roles actually grant, from Microsoft's
 * own table on the Exchange app-RBAC documentation.
 *
 * ONLY the roles whose name does not already name their permission are listed.
 * `Application Mail.Read`, `Application EWS.AccessAsApp` and the rest of the
 * catalog are named after the single permission they carry, so a detail line
 * there would repeat the role name back at the reader. The two below are the
 * cases where the name actively hides the scope of the grant — "Exchange Full
 * Access" reaching calendars and contacts is exactly what an admin does not
 * expect from the name.
 *
 * Microsoft documents that roles may be added over time, so an unknown role
 * shows its NAME and no permissions, rather than an invented claim about what
 * it grants.
 */
// A Map, not a plain object: the key is a role name Graph supplied, and a bare
// index into an object literal would resolve "toString" to a function.
export const APPLICATION_ROLE_PERMISSIONS = new Map<string, string[]>([
  ["Application Mail Full Access", ["Mail.ReadWrite", "Mail.Send"]],
  [
    "Application Exchange Full Access",
    [
      "Mail.ReadWrite",
      "Mail.Send",
      "MailboxSettings.ReadWrite",
      "Calendars.ReadWrite",
      "Contacts.ReadWrite",
    ],
  ],
]);

/**
 * Is this Exchange's way of saying "I have never heard of this principal"?
 *
 * Before a role can be assigned to an application, an admin must create the
 * Exchange-side service principal (`New-ServicePrincipal` in Exchange Online).
 * Until that exists, Exchange cannot resolve the identity and answers 400 with
 * a message naming the bare object id — see the integration test that pins the
 * wording. That is NOT an error condition: no Exchange service principal means
 * no application RBAC assignments can exist, so the honest rendering is an
 * empty section, which the footnote already explains. Reporting it as a failure
 * would put an amber warning box on nearly every application in the tenant.
 *
 * Deliberately narrow: any other 400 is a genuine query-shape problem and must
 * still surface. If Microsoft rewords the message we fall back to showing the
 * error, which is the safe direction to fail in.
 */
export function isUnknownExchangePrincipal(
  status: number,
  message: string,
): boolean {
  return status === 400 && /could ?n(?:'|’)?o?t be found/i.test(message);
}

/**
 * The `principalId` filter value for a service principal.
 *
 * Exchange's RBAC provider identifies principals by PATH, not by bare object id
 * — `principalId eq '5d39cc4d-…'` returns nothing rather than failing, which is
 * the worst possible answer for this tool. Built in one place and pinned by a
 * test so the prefix cannot silently drift.
 */
export function exchangePrincipalId(spObjectId: string): string {
  return `/ServicePrincipals/${spObjectId}`;
}

/** Matches a bare GUID anywhere in a string. */
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Every distinct object id a recipient filter names.
 *
 * A management scope that targets ONE mailbox is written as a recipient filter
 * on an object id — `Guid -eq '<recipient-guid>'` — so the fact an admin wants
 * ("which mailbox?") arrives as a bare GUID. The filter is Exchange's own OPATH
 * expression and may combine several conditions, so nothing here parses it:
 * pull the ids out, resolve what resolves, leave the rest alone.
 *
 * These are **Exchange** recipient ids, NOT Entra object ids — verified on a
 * live mailbox, which carried three different values for `Guid`, `ExchangeGuid`
 * and `ExternalDirectoryObjectId`, with only the last known to Entra and only
 * the first appearing in the filter. Microsoft Graph cannot translate between
 * them, which is why resolving these costs an Exchange cmdlet.
 */
export function guidsInFilter(filter: string): string[] {
  return [...new Set(filter.match(GUID) ?? [])];
}

/**
 * Substitute resolved names for the object ids in a recipient filter, in place.
 *
 * Keeps the filter's structure so it stays visible what the scope tests on
 * (`Guid -eq …` targets one mailbox; `Department -eq …` targets a set — the
 * difference is what the scope MEANS), and leaves any id that did not resolve
 * exactly as it was. Inventing a label for one would be worse than showing it.
 */
export function labelFilterGuids(
  filter: string,
  labelById: Map<string, string>,
): string {
  return filter.replace(GUID, (id) => labelById.get(id.toLowerCase()) ?? id);
}

/**
 * Turn an assignment's two mutually-exclusive scope fields into a scope
 * descriptor. No new AccessScopeLevel values: the organization, an AU and a
 * management scope are all levels the Exchange user plane already uses.
 */
function describeScope(
  a: RawExchangeAppRoleAssignment,
  appScopeById: Map<string, string>,
): { scopeLevel: AccessScopeLevel; scopeId: string; scopeName?: string } {
  // A custom management scope (New-ManagementScope) — the recipient filter is
  // the whole point of the row, so it carries the name when one resolved.
  if (a.appScopeId) {
    return {
      scopeLevel: "exchangeManagementScope",
      scopeId: a.appScopeId,
      scopeName: appScopeById.get(a.appScopeId),
    };
  }
  const scope = a.directoryScopeId ?? "/";
  if (scope === "/")
    return {
      scopeLevel: "exchangeOrganization",
      scopeId: "/",
      scopeName: "Organization",
    };
  const au = /^\/AdministrativeUnits\/(.+)$/i.exec(scope);
  // The AU id alone, so the shared resolveAuNames() pass fills in the name.
  if (au) return { scopeLevel: "administrativeUnit", scopeId: au[1] };
  const user = /^\/Users\/(.+)$/i.exec(scope);
  if (user) return { scopeLevel: "other", scopeId: user[1] };
  // Anything else passes through with its raw string rather than being dropped.
  return { scopeLevel: "other", scopeId: scope };
}

/**
 * Build the Exchange rows for one service principal.
 *
 * Every row is standing and direct: Exchange application RBAC has no PIM
 * equivalent, and an app-RBAC assignment names the service principal itself —
 * Microsoft documents that an application cannot become a member of a role
 * group, so there is no indirect path to model. Exchange role ids are not Entra
 * role-template ids, so the tier data cannot classify them.
 */
export function buildExchangeAppRbacRows(
  assignments: RawExchangeAppRoleAssignment[],
  roleNameById: Map<string, string>,
  appScopeById: Map<string, string>,
): AccessAssignment[] {
  return assignments
    .map((a): AccessAssignment => {
      const roleName = roleNameById.get(a.roleDefinitionId) ?? a.roleDefinitionId;
      const permissions = APPLICATION_ROLE_PERMISSIONS.get(roleName);
      return {
        key: `exo-app:${a.id}`,
        plane: "exchange",
        roleId: a.roleDefinitionId,
        roleName,
        roleDetail: permissions?.join(", "),
        ...describeScope(a, appScopeById),
        via: { kind: "direct" },
        state: "active-permanent",
        tier: null,
      };
    })
    .sort((x, y) => x.roleName.localeCompare(y.roleName));
}
