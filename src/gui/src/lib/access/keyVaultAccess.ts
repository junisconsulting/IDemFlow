/**
 * Key Vault legacy access-policy rules for the Access Analyzer. Pure — no I/O.
 *
 * Key Vault has TWO permission models. Modern vaults use Azure RBAC, which the
 * Azure plane's `Microsoft.Authorization` query already sees. Older ones use
 * per-vault **access policies**, stored on the vault resource itself and
 * therefore invisible to that query — a principal can hold full secret access to
 * a vault while the Azure RBAC section shows nothing at all.
 *
 * THE RULE THAT MATTERS: a vault with `enableRbacAuthorization: true` can still
 * carry leftover `accessPolicies` entries, and they grant NOTHING. Reporting
 * them would be a phantom-access false positive — the worst kind for a tool an
 * admin acts on. `false` or absent/null means the policies are live (null is
 * what vaults created with older api-versions project).
 *
 * These rows ride the `azure` plane rather than getting a section of their own:
 * they are Azure resource access, they carry a real scope and — unlike the
 * application-only dimensions — access policies match ANY object id including
 * groups, so `via` is genuinely populated. It fits AccessAssignment properly.
 */

import type { AccessAssignment, AccessVia } from "@/types/access";

/** One (vault, policy) pair as projected by the Resource Graph query. */
export interface RawKeyVaultPolicyRow {
  /** Vault ARM id. */
  id: string;
  name?: string;
  resourceGroup?: string;
  subscriptionId?: string;
  /**
   * `properties.enableRbacAuthorization`. TRUE means the vault is on Azure RBAC
   * and any policy rows are stale and inert. Null/undefined means access
   * policies are live — vaults created with older api-versions omit the field.
   */
  rbacEnabled?: boolean | null;
  /** The policy's `objectId` — the principal it grants to. */
  policyObjectId?: string;
  /**
   * Set only for compound-identity policies, where BOTH an application and a
   * user must be present in the token. Surfaced because such a policy does not
   * grant the principal access on its own.
   */
  policyApplicationId?: string | null;
  permKeys?: string[] | null;
  permSecrets?: string[] | null;
  permCertificates?: string[] | null;
  permStorage?: string[] | null;
}

/** The four permission families, in the order an admin reads them. */
const FAMILIES: [keyof RawKeyVaultPolicyRow, string][] = [
  ["permSecrets", "Secrets"],
  ["permKeys", "Keys"],
  ["permCertificates", "Certificates"],
  ["permStorage", "Storage"],
];

/** How many verbs to spell out per family before collapsing to a count. */
const MAX_VERBS = 4;

/** roleId prefix of an access-policy row: no role definition exists for one. */
const ACCESS_POLICY_ROLE_ID = "keyvault-access-policy:";

/**
 * An access-policy row rides the azure plane but is not an Azure role, so it
 * has no Azure level: its Tier cell shows "—".
 */
export function isAccessPolicyRow(a: AccessAssignment): boolean {
  return a.roleId.startsWith(ACCESS_POLICY_ROLE_ID);
}

/**
 * "Secrets: get, list · Keys: 9 permissions" — compact enough for a table cell,
 * specific enough to act on. A family with no verbs is omitted entirely rather
 * than shown as empty.
 */
export function accessPolicyLabel(row: RawKeyVaultPolicyRow): string {
  const parts: string[] = [];
  for (const [key, label] of FAMILIES) {
    const verbs = (row[key] as string[] | null | undefined) ?? [];
    if (verbs.length === 0) continue;
    parts.push(
      verbs.length > MAX_VERBS
        ? `${label}: ${verbs.length} permissions`
        : `${label}: ${verbs.join(", ")}`,
    );
  }
  return parts.join(" · ");
}

/**
 * Project Resource Graph rows into Azure-plane assignments.
 *
 * Rows are dropped in exactly three cases, each for a reason that is about
 * correctness rather than tidiness:
 *   - the vault uses Azure RBAC, so the policy is inert (see the module note);
 *   - the policy grants no verb at all, so there is nothing to report;
 *   - the objectId is not one of the principals asked about (defensive — the
 *     query filters server-side, but a case mismatch must not slip through).
 */
export function buildKeyVaultRows(
  rows: readonly RawKeyVaultPolicyRow[],
  principalId: string,
  groupNameById: Map<string, string>,
): AccessAssignment[] {
  const lowerPrincipal = principalId.toLowerCase();
  const groupsByLowerId = new Map(
    [...groupNameById].map(([id, name]) => [id.toLowerCase(), { id, name }]),
  );

  const out: AccessAssignment[] = [];
  for (const row of rows) {
    // The whole point of projecting rbacEnabled: never report phantom access.
    if (row.rbacEnabled === true) continue;

    const objectId = (row.policyObjectId ?? "").toLowerCase();
    if (!objectId) continue;

    let via: AccessVia;
    if (objectId === lowerPrincipal) {
      via = { kind: "direct" };
    } else {
      const group = groupsByLowerId.get(objectId);
      if (!group) continue;
      via = { kind: "group", groupId: group.id, groupName: group.name };
    }

    const label = accessPolicyLabel(row);
    if (!label) continue;

    out.push({
      // One policy per (vault, principal), so the pair is already unique.
      key: `kv-policy:${row.id}:${objectId}`,
      plane: "azure",
      // No role definition exists for an access policy — the permission set IS
      // the role. Using the vault id keeps the key stable without inventing one.
      roleId: `${ACCESS_POLICY_ROLE_ID}${row.id}`,
      roleName: row.policyApplicationId
        ? `Access policy (compound identity): ${label}`
        : `Access policy: ${label}`,
      scopeLevel: "resource",
      scopeId: row.id,
      scopeName: row.name ?? row.id,
      via,
      // Access policies have no PIM and no expiry.
      state: "active-permanent",
      // Not a role on either tier scale (see isAccessPolicyRow).
      tier: null,
    });
  }

  return out.sort(
    (a, b) =>
      (a.scopeName ?? "").localeCompare(b.scopeName ?? "") ||
      a.roleName.localeCompare(b.roleName),
  );
}
