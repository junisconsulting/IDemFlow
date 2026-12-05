import { describe, it, expect } from "vitest";
import { splitInheritedExchangeRoles } from "@/lib/access/exchangeInheritance";
import type { AccessAssignment } from "@/types/access";

const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const EXCHANGE_ADMIN = "29232cdf-9323-42fd-ade2-1d097af3e4de";

/** An Entra directory-role row (only `roleId` matters to the splitter). */
function entraRole(roleId: string): AccessAssignment {
  return {
    key: `entra:${roleId}`,
    plane: "entra",
    roleId,
    roleName: roleId,
    scopeLevel: "tenant",
    scopeId: "/",
    via: { kind: "direct" },
    state: "active-permanent",
    tier: null,
  };
}

/** An Exchange row inherited through a role group (default: Organization Mgmt). */
function exoViaGroup(
  roleName: string,
  groupName = "Organization Management",
): AccessAssignment {
  return {
    key: `exo:${roleName}`,
    plane: "exchange",
    roleId: roleName,
    roleName,
    scopeLevel: "exchangeOrganization",
    scopeId: "Organization",
    scopeName: "Organization",
    via: { kind: "group", groupId: groupName, groupName },
    state: "active-permanent",
    tier: null,
  };
}

/** An explicitly, directly assigned Exchange row. */
function exoDirect(roleName: string): AccessAssignment {
  return {
    key: `exo:${roleName}`,
    plane: "exchange",
    roleId: roleName,
    roleName,
    scopeLevel: "exchangeOrganization",
    scopeId: "Organization",
    scopeName: "Organization",
    via: { kind: "direct" },
    state: "active-permanent",
    tier: null,
  };
}

describe("splitInheritedExchangeRoles", () => {
  it("collapses Organization Management rows when the user is a Global Admin", () => {
    const exchange = [exoViaGroup("Mail Recipients"), exoViaGroup("Transport Hygiene")];
    const { explicit, inherited } = splitInheritedExchangeRoles(exchange, [
      entraRole(GLOBAL_ADMIN),
    ]);
    expect(explicit).toEqual([]);
    expect(inherited).toEqual({
      roleGroup: "Organization Management",
      directoryRoles: ["Global Administrator"],
      roleCount: 2,
    });
  });

  it("keeps every row (inherited null) when the user holds no auto-mapping role", () => {
    const exchange = [exoViaGroup("Mail Recipients")];
    const { explicit, inherited } = splitInheritedExchangeRoles(exchange, [
      entraRole("some-other-role"),
    ]);
    expect(explicit).toEqual(exchange);
    expect(inherited).toBeNull();
  });

  it("returns inherited null when a Global Admin has no Organization Management rows", () => {
    const exchange = [exoViaGroup("Mail Recipients", "Recipient Management")];
    const { explicit, inherited } = splitInheritedExchangeRoles(exchange, [
      entraRole(GLOBAL_ADMIN),
    ]);
    expect(explicit).toEqual(exchange);
    expect(inherited).toBeNull();
  });

  it("lists both directory roles when the user holds Global AND Exchange Admin", () => {
    const { inherited } = splitInheritedExchangeRoles([exoViaGroup("Mail Recipients")], [
      entraRole(GLOBAL_ADMIN),
      entraRole(EXCHANGE_ADMIN),
    ]);
    expect(inherited?.directoryRoles).toEqual([
      "Global Administrator",
      "Exchange Administrator",
    ]);
  });

  it("keeps explicit rows (direct and non-OrgMgmt groups) while collapsing the inherited ones", () => {
    const exchange = [
      exoDirect("Mailbox Import Export"),
      exoViaGroup("Role Management", "Recipient Management"),
      exoViaGroup("Mail Recipients"),
      exoViaGroup("Transport Hygiene"),
    ];
    const { explicit, inherited } = splitInheritedExchangeRoles(exchange, [
      entraRole(EXCHANGE_ADMIN),
    ]);
    expect(explicit.map((r) => r.roleName)).toEqual([
      "Mailbox Import Export",
      "Role Management",
    ]);
    expect(inherited?.roleCount).toBe(2);
  });

  it("matches the directory-role GUID case-insensitively", () => {
    const { inherited } = splitInheritedExchangeRoles(
      [exoViaGroup("Mail Recipients")],
      [entraRole(GLOBAL_ADMIN.toUpperCase())],
    );
    expect(inherited?.directoryRoles).toEqual(["Global Administrator"]);
  });
});
