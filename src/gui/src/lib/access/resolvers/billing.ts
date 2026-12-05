/**
 * Azure Billing RBAC resolver for the Access Analyzer.
 *
 * IMPURE: takes an ActiveTenantSession and rides the SAME ARM token as the
 * Azure plane — no new scope. The client lives in `lib/billing/billingApi.ts`,
 * the pure row rules in `lib/access/billingAccess.ts`.
 *
 * The billing account scope sits BESIDE the management-group tree and uses its
 * own RBAC system (Microsoft.Billing/billingRoleAssignments), so the Azure
 * plane's Microsoft.Authorization query can never see it.
 */

import type { ActiveTenantSession } from "@/contexts/TenantContext";
import { fetchBillingRoleAssignments } from "@/lib/billing/billingApi";
import { buildBillingRows } from "@/lib/access/billingAccess";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import type { AccessAssignment } from "@/types/access";

/**
 * Resolve the billing roles a principal holds, directly or through a group.
 * Group attribution reuses the transitive group set the Entra plane built.
 */
export async function resolveBillingAccess(
  session: ActiveTenantSession,
  principalId: string,
  groupNameById: Map<string, string>,
): Promise<AccessAssignment[]> {
  const principalIds = new Set([principalId, ...groupNameById.keys()]);
  const { assignments, roleNameById } = await fetchBillingRoleAssignments(
    session,
    principalIds,
  );
  return buildBillingRows(
    assignments,
    roleNameById,
    groupNameById,
    principalId,
  );
}

/**
 * Map an Azure Billing read failure to an actionable note. Billing rides the
 * same ARM token as the Azure plane, so 401 is the shared consent case; 403
 * means the signed-in account holds no billing read role on the accounts
 * queried (billing RBAC is separate from resource-hierarchy RBAC).
 */
export function mapBillingError(err: unknown): string {
  if (err instanceof GraphApiError) {
    if (err.status === 403)
      return (
        "No billing RBAC read access on the accounts queried — the signed-in " +
        "account needs at least a Billing account, profile or invoice-section " +
        "reader role. Billing roles are separate from Azure resource roles."
      );
    if (err.status === 401)
      return (
        "Azure billing access needs the one-time consent for the Azure Service " +
        "Management API. Ask a Global Administrator to grant it, then run the " +
        "analysis again."
      );
  }
  const msg = getErrorMessage(err);
  if (/consent|interaction|popup|cancel|window/i.test(msg))
    return "Azure sign-in was cancelled or blocked. Click Analyze again to retry.";
  return `Couldn't load Azure billing role assignments: ${msg}`;
}
