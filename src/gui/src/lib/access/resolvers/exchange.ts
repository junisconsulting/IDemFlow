/**
 * Exchange Online management-role resolver for the Access Analyzer.
 *
 * IMPURE: takes an ActiveTenantSession (outlook.office365.com token audience)
 * and returns rows, through the backend relay `/api/exo/invoke`. The pure rule
 * that collapses directory-role-inherited rows lives in
 * `lib/access/exchangeInheritance.ts`.
 */

import type { ActiveTenantSession } from "@/contexts/TenantContext";
import { invokeExoCmdlet, ExchangeApiError } from "@/lib/exo/adminApi";
import { getErrorMessage } from "@/lib/errors";
import type {
  AccessAssignment,
  AccessScopeLevel,
  AccessVia,
} from "@/types/access";

/**
 * One row from Get-ManagementRoleAssignment. The Admin API returns PascalCase
 * properties whose values are sometimes plain strings and sometimes objects
 * carrying a Name — hence `unknown` plus asExoName() rather than assumptions.
 */
interface ExoRoleAssignmentRow {
  Name?: string;
  Identity?: unknown;
  Role?: unknown;
  RoleAssigneeName?: unknown;
  AssignmentMethod?: unknown;
  CustomRecipientWriteScope?: unknown;
  RecipientAdministrativeUnitScope?: unknown;
  Enabled?: boolean;
}

/** Coerce an Exchange property (string | {Name} | {DisplayName}) to a name. */
function asExoName(value: unknown): string | undefined {
  if (typeof value === "string") return value || undefined;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    for (const key of ["Name", "DisplayName", "Identity"]) {
      const v = o[key];
      if (typeof v === "string" && v) return v;
    }
  }
  return undefined;
}

/**
 * Resolve the Exchange Online management roles a user holds.
 *
 * `Get-ManagementRoleAssignment -RoleAssignee <upn>` returns, in ONE call, both
 * the direct assignments and the ones inherited through role groups / role
 * assignment policies — Exchange does the membership expansion itself, and
 * reports how via AssignmentMethod. That matters because Graph exposes no role
 * group membership at all (see tests/integration/exchange-rbac.int.test.ts).
 *
 * Mailbox delegation (Full Access / Send As / Send on Behalf / folder rights)
 * is deliberately out of scope: answering "which mailboxes can this user open?"
 * has no reverse index and would mean scanning every mailbox.
 */
export async function resolveExchangeAccess(
  session: ActiveTenantSession,
  userPrincipalName: string,
): Promise<AccessAssignment[]> {
  const rows = await invokeExoCmdlet<ExoRoleAssignmentRow>(
    session,
    "Get-ManagementRoleAssignment",
    { RoleAssignee: userPrincipalName },
  );

  const out: AccessAssignment[] = [];
  for (const row of rows) {
    // A disabled assignment grants nothing — listing it would overstate access.
    if (row.Enabled === false) continue;

    const roleName = asExoName(row.Role) ?? "Unknown role";
    const method = asExoName(row.AssignmentMethod) ?? "Direct";
    const assignee = asExoName(row.RoleAssigneeName);

    // AssignmentMethod is Exchange's own direct/indirect verdict:
    // Direct | RoleGroup | SecurityGroup | RoleAssignmentPolicy.
    const via: AccessVia =
      method === "Direct" || !assignee
        ? { kind: "direct" }
        : { kind: "group", groupId: assignee, groupName: assignee };

    // Exchange scopes: an AU, a recipient-filter management scope, or the
    // whole organization (the default write scope).
    const auScope = asExoName(row.RecipientAdministrativeUnitScope);
    const customScope = asExoName(row.CustomRecipientWriteScope);
    let scopeLevel: AccessScopeLevel = "exchangeOrganization";
    let scopeName = "Organization";
    if (auScope) {
      scopeLevel = "administrativeUnit";
      scopeName = auScope;
    } else if (customScope) {
      scopeLevel = "exchangeManagementScope";
      scopeName = customScope;
    }

    out.push({
      key: `exo:${asExoName(row.Identity) ?? row.Name ?? `${roleName}|${assignee ?? "direct"}`}`,
      plane: "exchange",
      roleId: roleName,
      roleName,
      scopeLevel,
      scopeId: scopeName,
      scopeName,
      via,
      // Exchange RBAC has no PIM eligibility in this model — all standing.
      state: "active-permanent",
      tier: null,
    });
  }
  return out;
}

/** Map an Exchange resolution failure to an actionable, plain-language note. */
export function mapExchangeError(err: unknown): string {
  if (err instanceof ExchangeApiError) {
    if (err.status === 401)
      return "Exchange access needs a one-time consent for the Office 365 Exchange Online API (Exchange.Manage). Ask a Global Administrator to grant it on the app registration.";
    if (err.status === 403)
      return (
        "Exchange refused the read (RBAC). Global Administrator and Exchange " +
        "Administrator already map to Organization Management, so if you hold " +
        "one of those, the usual cause is that the role is PIM-eligible and not " +
        "currently activated — activate it and run the analysis again. " +
        "Otherwise the account needs an Exchange role group such as " +
        "View-Only Organization Management." +
        // Exchange's own reason distinguishes a consent gap from an RBAC gap;
        // the guidance above only covers the latter.
        (err.detail ? ` Exchange reported: ${err.detail}` : "")
      );
    return err.message;
  }
  const msg = getErrorMessage(err);
  if (/consent|interaction|popup|cancel|window/i.test(msg))
    return "Exchange sign-in was cancelled or blocked. Click Analyze again to retry.";
  return `Couldn't load Exchange role assignments: ${msg}`;
}
