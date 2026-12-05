/**
 * Azure Billing RBAC client for the Access Analyzer's Billing plane.
 *
 * The billing account scope sits BESIDE the management-group hierarchy and uses
 * its own RBAC system — `Microsoft.Billing/billingRoleAssignments` — which the
 * Azure plane's `Microsoft.Authorization` query cannot see. This client
 * enumerates it: list the billing accounts the signed-in admin can read, read
 * each account's `agreementType`, and branch on it to walk the correct child
 * scopes (MCA: billing profiles → invoice sections; MPA/CSP: billing profiles +
 * customers; EA: departments + enrollment accounts), reading role assignments at
 * every scope and keeping the ones the analyzed user holds.
 *
 * Read-only: GET only, on the delegated ARM token (management.azure.com), whose
 * scope is already consented for the Azure plane. Authorization is governed by
 * the caller's own billing RBAC — scopes the admin can't read are simply absent.
 *
 * Best-effort throughout: a child scope that doesn't support role listing (or
 * that the caller can't read) is swallowed so it never sinks the whole plane.
 */

import { armGetAllPages, executeArmFetch } from "@/lib/graph/arm";
import type { ActiveTenantSession } from "@/contexts/TenantContext";

const ARM_BASE = "https://management.azure.com";
const API = "api-version=2024-04-01";

/** A billing account as returned by the accounts list. */
interface BillingAccount {
  id: string;
  properties?: {
    agreementType?: string;
    hasReadAccess?: boolean;
  };
}

/** A child billing scope (profile / invoice section / customer / department / …). */
interface BillingChild {
  /** Fully-qualified scope resource id (starts with /providers/Microsoft.Billing/…). */
  id: string;
}

/** One raw billing role assignment (Microsoft.Billing/…/billingRoleAssignments). */
export interface RawBillingAssignment {
  id: string;
  properties?: {
    principalId?: string;
    principalType?: string;
    roleDefinitionId?: string;
    scope?: string;
    billingAccountDisplayName?: string;
    billingProfileDisplayName?: string;
    invoiceSectionDisplayName?: string;
    customerDisplayName?: string;
  };
}

/** A billing role definition (its display name is what the table shows). */
interface BillingRoleDefinition {
  properties?: { roleName?: string };
}

/** The matched assignments plus a role-name lookup resolved for them. */
export interface BillingAccessResult {
  assignments: RawBillingAssignment[];
  roleNameById: Map<string, string>;
}

/**
 * Fetch every Billing RBAC assignment the analyzed user holds (directly or
 * through one of their groups), across all readable billing accounts.
 */
export async function fetchBillingRoleAssignments(
  session: ActiveTenantSession,
  principalIds: Set<string>,
): Promise<BillingAccessResult> {
  const accounts = await armGetAllPages<BillingAccount>(
    session,
    `${ARM_BASE}/providers/Microsoft.Billing/billingAccounts?${API}`,
  );

  // List a child collection under a scope, tolerating collections an agreement
  // type doesn't support (or that the caller can't read).
  const listChildren = async (
    parentId: string,
    kind: string,
  ): Promise<BillingChild[]> => {
    try {
      return await armGetAllPages<BillingChild>(
        session,
        `${ARM_BASE}${parentId}/${kind}?${API}`,
      );
    } catch {
      return [];
    }
  };

  // 1. Discover every scope id whose role assignments we need to read, per the
  //    account's agreement type. MOSP has no billingRoleAssignments API, so it
  //    contributes only its account id, which simply reads empty.
  const scopeIds: string[] = [];
  await Promise.all(
    accounts
      .filter((a) => a.properties?.hasReadAccess !== false)
      .map(async (account) => {
        const baId = account.id;
        const agreement = account.properties?.agreementType;
        scopeIds.push(baId);

        if (
          agreement === "MicrosoftCustomerAgreement" ||
          agreement === "MicrosoftPartnerAgreement"
        ) {
          const profiles = await listChildren(baId, "billingProfiles");
          for (const bp of profiles) {
            scopeIds.push(bp.id);
            if (agreement === "MicrosoftCustomerAgreement") {
              for (const is of await listChildren(bp.id, "invoiceSections")) {
                scopeIds.push(is.id);
              }
            }
          }
          if (agreement === "MicrosoftPartnerAgreement") {
            for (const c of await listChildren(baId, "customers")) {
              scopeIds.push(c.id);
            }
          }
        } else if (agreement === "EnterpriseAgreement") {
          for (const d of await listChildren(baId, "departments")) {
            scopeIds.push(d.id);
          }
          for (const ea of await listChildren(baId, "enrollmentAccounts")) {
            scopeIds.push(ea.id);
          }
        }
      }),
  );

  // 2. Read role assignments at every discovered scope in parallel; keep only
  //    the analyzed user's (direct or via a group). Push is safe across awaits —
  //    JS is single-threaded.
  const matched: RawBillingAssignment[] = [];
  await Promise.all(
    scopeIds.map(async (scopeId) => {
      try {
        const rows = await armGetAllPages<RawBillingAssignment>(
          session,
          `${ARM_BASE}${scopeId}/billingRoleAssignments?${API}`,
        );
        for (const r of rows) {
          const pid = r.properties?.principalId;
          if (pid && principalIds.has(pid)) matched.push(r);
        }
      } catch {
        // Per-scope best-effort: a scope that can't be read (or an agreement
        // type that doesn't support role listing there) is skipped.
      }
    }),
  );

  // 3. Resolve role names for the matched assignments only (deduped) — the
  //    assignment carries a roleDefinitionId, not the name.
  const roleNameById = new Map<string, string>();
  const distinctRoleIds = [
    ...new Set(
      matched
        .map((m) => m.properties?.roleDefinitionId)
        .filter((x): x is string => !!x),
    ),
  ];
  await Promise.all(
    distinctRoleIds.map(async (rid) => {
      try {
        const res = await executeArmFetch(session, `${ARM_BASE}${rid}?${API}`, {
          method: "GET",
        });
        const def = (await res.json()) as BillingRoleDefinition;
        if (def.properties?.roleName) roleNameById.set(rid, def.properties.roleName);
      } catch {
        // The mapper falls back to the role definition GUID.
      }
    }),
  );

  return { assignments: matched, roleNameById };
}
