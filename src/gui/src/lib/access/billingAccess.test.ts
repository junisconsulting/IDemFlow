import { describe, it, expect } from "vitest";
import { buildBillingRows } from "@/lib/access/billingAccess";
import type { RawBillingAssignment } from "@/lib/billing/billingApi";

const BA = "/providers/Microsoft.Billing/billingAccounts/BA1";
const USER = "user-1";
const roleNames = new Map([
  [`${BA}/billingRoleDefinitions/owner`, "Billing account owner"],
]);
const groups = new Map([["grp-1", "Finance Team"]]);

/** One raw assignment; id defaults to the scope. */
function assign(props: RawBillingAssignment["properties"]): RawBillingAssignment {
  return { id: props?.scope ?? "ra", properties: props };
}

describe("buildBillingRows", () => {
  it("emits a Direct row for a user's account-level assignment", () => {
    const rows = buildBillingRows(
      [
        assign({
          principalId: USER,
          roleDefinitionId: `${BA}/billingRoleDefinitions/owner`,
          scope: BA,
          billingAccountDisplayName: "Contoso Billing",
        }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].plane).toBe("billing");
    expect(rows[0].roleName).toBe("Billing account owner");
    expect(rows[0].via).toEqual({ kind: "direct" });
    expect(rows[0].scopeLevel).toBe("billingAccount");
    expect(rows[0].scopeName).toBe("Contoso Billing");
    expect(rows[0].state).toBe("active-permanent");
    expect(rows[0].tier).toBeNull();
  });

  it("emits a via-group row (named) for a group-assigned billing role", () => {
    const [row] = buildBillingRows(
      [assign({ principalId: "grp-1", roleDefinitionId: "x", scope: BA })],
      roleNames,
      groups,
      USER,
    );
    expect(row.via).toEqual({
      kind: "group",
      groupId: "grp-1",
      groupName: "Finance Team",
    });
  });

  it("classifies each billing scope level from its path", () => {
    const scopes: Array<[string, string]> = [
      [`${BA}`, "billingAccount"],
      [`${BA}/billingProfiles/BP1`, "billingProfile"],
      [`${BA}/billingProfiles/BP1/invoiceSections/IS1`, "invoiceSection"],
      [`${BA}/customers/C1`, "billingCustomer"],
      [`${BA}/departments/D1`, "billingDepartment"],
      [`${BA}/enrollmentAccounts/EA1`, "enrollmentAccount"],
    ];
    for (const [scope, level] of scopes) {
      const [row] = buildBillingRows(
        [assign({ principalId: USER, roleDefinitionId: "r", scope })],
        roleNames,
        groups,
        USER,
      );
      expect(row.scopeLevel).toBe(level);
    }
  });

  it("names a sub-scope from its display field and suffixes the account", () => {
    const [row] = buildBillingRows(
      [
        assign({
          principalId: USER,
          roleDefinitionId: "r",
          scope: `${BA}/billingProfiles/BP1/invoiceSections/IS1`,
          invoiceSectionDisplayName: "Engineering",
          billingAccountDisplayName: "Contoso Billing",
        }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(row.scopeLevel).toBe("invoiceSection");
    expect(row.scopeName).toBe("Engineering · Contoso Billing");
  });

  it("falls back to the role definition GUID when the name is unknown", () => {
    const [row] = buildBillingRows(
      [
        assign({
          principalId: USER,
          roleDefinitionId: `${BA}/billingRoleDefinitions/custom-guid`,
          scope: BA,
        }),
      ],
      roleNames,
      groups,
      USER,
    );
    expect(row.roleName).toBe("custom-guid");
  });

  it("skips assignments without a principal id", () => {
    const rows = buildBillingRows(
      [assign({ roleDefinitionId: "r", scope: BA })],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toEqual([]);
  });

  it("collapses duplicate assignments to the same role/scope/path", () => {
    const dup = {
      principalId: USER,
      roleDefinitionId: `${BA}/billingRoleDefinitions/owner`,
      scope: BA,
    };
    const rows = buildBillingRows(
      [assign(dup), assign(dup)],
      roleNames,
      groups,
      USER,
    );
    expect(rows).toHaveLength(1);
  });

  it("orders rows by role name", () => {
    const names = new Map([
      ["r-z", "Zebra"],
      ["r-a", "Alpha"],
    ]);
    const rows = buildBillingRows(
      [
        assign({ principalId: USER, roleDefinitionId: "r-z", scope: `${BA}/departments/D1` }),
        assign({ principalId: USER, roleDefinitionId: "r-a", scope: `${BA}/departments/D2` }),
      ],
      names,
      groups,
      USER,
    );
    expect(rows.map((r) => r.roleName)).toEqual(["Alpha", "Zebra"]);
  });
});
