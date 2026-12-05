import { describe, it, expect } from "vitest";
import {
  buildKeyVaultRows,
  accessPolicyLabel,
} from "@/lib/access/keyVaultAccess";
import type { RawKeyVaultPolicyRow } from "@/lib/access/keyVaultAccess";

const VAULT = "/subscriptions/s1/resourceGroups/rg1/providers/Microsoft.KeyVault/vaults/kv-prod";
const PRINCIPAL = "11111111-1111-1111-1111-111111111111";
const GROUP = "22222222-2222-2222-2222-222222222222";
const groups = new Map([[GROUP, "grp-az-platform-secretsreader"]]);

function row(over: Partial<RawKeyVaultPolicyRow> = {}): RawKeyVaultPolicyRow {
  return {
    id: VAULT,
    name: "kv-prod",
    rbacEnabled: false,
    policyObjectId: PRINCIPAL,
    permSecrets: ["get", "list"],
    ...over,
  };
}

describe("accessPolicyLabel", () => {
  it("lists the verbs per family, secrets first", () => {
    expect(
      accessPolicyLabel(row({ permSecrets: ["get", "list"], permKeys: ["get"] })),
    ).toBe("Secrets: get, list · Keys: get");
  });

  it("collapses a long verb list to a count", () => {
    expect(
      accessPolicyLabel(
        row({ permSecrets: ["get", "list", "set", "delete", "backup"] }),
      ),
    ).toBe("Secrets: 5 permissions");
  });

  it("omits families with no verbs rather than showing them empty", () => {
    expect(
      accessPolicyLabel(row({ permSecrets: ["get"], permKeys: [], permStorage: null })),
    ).toBe("Secrets: get");
  });

  it("is empty when the policy grants nothing at all", () => {
    expect(
      accessPolicyLabel(
        row({ permSecrets: [], permKeys: null, permCertificates: undefined }),
      ),
    ).toBe("");
  });
});

describe("buildKeyVaultRows", () => {
  it("projects a live access policy onto the azure plane", () => {
    const [r] = buildKeyVaultRows([row()], PRINCIPAL, groups);
    expect(r).toMatchObject({
      plane: "azure",
      roleName: "Access policy: Secrets: get, list",
      scopeLevel: "resource",
      scopeId: VAULT,
      scopeName: "kv-prod",
      via: { kind: "direct" },
      state: "active-permanent",
      tier: null,
    });
  });

  it("DROPS policies on a vault that uses Azure RBAC", () => {
    // The single most important rule here: such entries are stale leftovers and
    // grant nothing. Reporting them would be phantom access.
    expect(buildKeyVaultRows([row({ rbacEnabled: true })], PRINCIPAL, groups)).toEqual(
      [],
    );
  });

  it("keeps policies when rbacEnabled is false, null or absent", () => {
    // Vaults created with older api-versions project the field as null; that
    // means access policies are LIVE, not unknown.
    for (const rbacEnabled of [false, null, undefined]) {
      expect(
        buildKeyVaultRows([row({ rbacEnabled })], PRINCIPAL, groups),
      ).toHaveLength(1);
    }
  });

  it("matches the objectId case-insensitively", () => {
    // ARM and Graph disagree on GUID casing often enough that this must not be
    // an exact compare.
    const rows = buildKeyVaultRows(
      [row({ policyObjectId: PRINCIPAL.toUpperCase() })],
      PRINCIPAL,
      groups,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].via).toEqual({ kind: "direct" });
  });

  it("attributes a group's policy through that group", () => {
    const [r] = buildKeyVaultRows([row({ policyObjectId: GROUP })], PRINCIPAL, groups);
    expect(r.via).toEqual({
      kind: "group",
      groupId: GROUP,
      groupName: "grp-az-platform-secretsreader",
    });
  });

  it("drops a policy belonging to an unrelated principal", () => {
    expect(
      buildKeyVaultRows(
        [row({ policyObjectId: "99999999-9999-9999-9999-999999999999" })],
        PRINCIPAL,
        groups,
      ),
    ).toEqual([]);
  });

  it("drops a policy that grants no verb", () => {
    expect(
      buildKeyVaultRows([row({ permSecrets: [] })], PRINCIPAL, groups),
    ).toEqual([]);
  });

  it("flags a compound-identity policy, which does not grant on its own", () => {
    const [r] = buildKeyVaultRows(
      [row({ policyApplicationId: "app-1" })],
      PRINCIPAL,
      groups,
    );
    expect(r.roleName).toContain("compound identity");
  });

  it("falls back to the vault id when the name is missing", () => {
    const [r] = buildKeyVaultRows([row({ name: undefined })], PRINCIPAL, groups);
    expect(r.scopeName).toBe(VAULT);
  });

  it("sorts by vault name", () => {
    const rows = buildKeyVaultRows(
      [
        row({ id: `${VAULT}-z`, name: "kv-zulu" }),
        row({ id: `${VAULT}-a`, name: "kv-alpha" }),
      ],
      PRINCIPAL,
      groups,
    );
    expect(rows.map((r) => r.scopeName)).toEqual(["kv-alpha", "kv-zulu"]);
  });
});
