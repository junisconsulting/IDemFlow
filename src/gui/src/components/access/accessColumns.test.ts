import { describe, it, expect } from "vitest";
import { assignmentTierRank } from "@/components/access/AccessColumns";
import { buildKeyVaultRows } from "@/lib/access/keyVaultAccess";
import type { AccessAssignment, AccessPlane } from "@/types/access";

/** Owner (Azure Level 0) and Reader (Azure Level 2) in the tier data. */
const AZURE_L0_ROLE = "8e3af657-a8ff-443c-a75c-2fe8c4bcb635";
const AZURE_L2_ROLE = "acdd72a7-3385-48ef-bd42-f606fba81ae7";

/** A minimal assignment; override only the fields a test cares about. */
function row(p: Partial<AccessAssignment> & { plane: AccessPlane }): AccessAssignment {
  return {
    key: `${p.plane}:${p.roleId ?? "r"}`,
    roleId: "role-id",
    roleName: "Some Role",
    scopeLevel: "tenant",
    scopeId: "/",
    via: { kind: "direct" },
    state: "active-permanent",
    tier: null,
    ...p,
  };
}

/** A Key Vault access policy row: not a role, so it has no tier. */
function accessPolicyRow(): AccessAssignment {
  return buildKeyVaultRows(
    [{ id: "/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv", policyObjectId: "u1", permSecrets: ["get"] }],
    "u1",
    new Map(),
  )[0];
}

/** The keys of rows sorted by tier rank, as the Tier column sorts them. */
function sortedKeys(rows: AccessAssignment[]): string[] {
  return [...rows].sort((a, b) => assignmentTierRank(a) - assignmentTierRank(b)).map((r) => r.key);
}

describe("assignmentTierRank", () => {
  it("sorts Azure rows on its own three levels, a custom role as Unclassified and a Key Vault access policy last", () => {
    const policy = accessPolicyRow();
    const rows = [
      { ...policy, key: "policy" },
      row({ plane: "azure", key: "custom", roleId: "dddddddd-0000-0000-0000-000000000001" }),
      row({ plane: "azure", key: "tier3", roleId: AZURE_L2_ROLE }),
      row({ plane: "azure", key: "tier0", roleId: AZURE_L0_ROLE }),
    ];
    expect(sortedKeys(rows)).toEqual(["tier0", "tier3", "custom", "policy"]);
  });
});
