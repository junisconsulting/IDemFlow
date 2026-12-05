/**
 * Mapping for the Access Analyzer's Billing plane.
 *
 * Turns the raw `Microsoft.Billing/billingRoleAssignments` the client collected
 * (see `lib/billing/billingApi.ts`) into the display rows the table renders.
 * Kept pure: scope classification, naming and ordering are decided without a
 * network call, so they are testable.
 *
 * Billing RBAC is its own system: no PIM (every assignment is standing) and no
 * tier (billing role ids are not in the tier data), exactly like the
 * Fabric plane. A role can be assigned to a group, so — as in the Azure plane —
 * a match on one of the user's transitive groups renders as `via {group}`.
 */

import type {
  AccessAssignment,
  AccessScopeLevel,
  AccessVia,
} from "@/types/access";
import type { RawBillingAssignment } from "@/lib/billing/billingApi";

/**
 * Classify a billing scope from its resource-path. Order matters: an invoice
 * section's path also contains `/billingProfiles/`, so the most specific
 * segment is checked first.
 */
function levelFromScope(scope: string): AccessScopeLevel {
  const lower = scope.toLowerCase();
  if (lower.includes("/invoicesections/")) return "invoiceSection";
  if (lower.includes("/customers/")) return "billingCustomer";
  if (lower.includes("/billingprofiles/")) return "billingProfile";
  if (lower.includes("/departments/")) return "billingDepartment";
  if (lower.includes("/enrollmentaccounts/")) return "enrollmentAccount";
  return "billingAccount";
}

/**
 * A readable scope label from the assignment's inline display-name fields,
 * suffixed with the billing account for context. EA department / enrollment
 * scopes carry no inline name, so they fall back to the scope's last segment.
 */
function billingScopeName(
  a: RawBillingAssignment,
  level: AccessScopeLevel,
  scope: string,
): string {
  const p = a.properties ?? {};
  const account = p.billingAccountDisplayName?.trim();
  const specific =
    level === "invoiceSection"
      ? p.invoiceSectionDisplayName
      : level === "billingProfile"
        ? p.billingProfileDisplayName
        : level === "billingCustomer"
          ? p.customerDisplayName
          : level === "billingAccount"
            ? account
            : undefined;
  const fallback = scope.split("/").filter(Boolean).pop() || scope;
  const name = specific?.trim() || fallback;
  return account && level !== "billingAccount" ? `${name} · ${account}` : name;
}

/**
 * Build every Billing row for one user: one row per assignment the user holds,
 * `via` direct or through a group, deduped by role + scope + path.
 */
export function buildBillingRows(
  assignments: RawBillingAssignment[],
  roleNameById: Map<string, string>,
  transitiveGroupsById: Map<string, string>,
  userId: string,
): AccessAssignment[] {
  const byKey = new Map<string, AccessAssignment>();

  for (const a of assignments) {
    const p = a.properties ?? {};
    const principalId = p.principalId;
    if (!principalId) continue;

    const roleDefinitionId = p.roleDefinitionId ?? "";
    const scope = p.scope ?? a.id;
    const scopeLevel = levelFromScope(scope);

    const via: AccessVia =
      principalId === userId
        ? { kind: "direct" }
        : {
            kind: "group",
            groupId: principalId,
            groupName: transitiveGroupsById.get(principalId) ?? principalId,
          };
    const viaKey = via.kind === "direct" ? "direct" : via.groupId;
    const key = `billing:${roleDefinitionId}:${scope}:${viaKey}`;
    if (byKey.has(key)) continue;

    const roleGuid =
      roleDefinitionId.split("/").filter(Boolean).pop() || roleDefinitionId;
    byKey.set(key, {
      key,
      plane: "billing",
      roleId: roleDefinitionId,
      roleName: roleNameById.get(roleDefinitionId) || roleGuid || "Unknown role",
      scopeLevel,
      scopeId: scope,
      scopeName: billingScopeName(a, scopeLevel, scope),
      via,
      state: "active-permanent",
      tier: null,
    });
  }

  return [...byKey.values()].sort((x, y) => x.roleName.localeCompare(y.roleName));
}
