import { describe, it, expect } from "vitest";
import {
  APPLICATION_ROLE_PERMISSIONS,
  buildExchangeAppRbacRows,
  exchangePrincipalId,
  guidsInFilter,
  isUnknownExchangePrincipal,
  labelFilterGuids,
} from "@/lib/access/exchangeAppRbac";
import type { RawExchangeAppRoleAssignment } from "@/lib/access/exchangeAppRbac";

/** A minimal raw assignment; override only what a test cares about. */
function raw(
  p: Partial<RawExchangeAppRoleAssignment> = {},
): RawExchangeAppRoleAssignment {
  return {
    id: "a1",
    principalId: "/ServicePrincipals/sp-1",
    roleDefinitionId: "rd-1",
    directoryScopeId: "/",
    appScopeId: null,
    ...p,
  };
}

const ROLES = new Map([
  ["rd-1", "Application Mail.Read"],
  ["rd-full", "Application Exchange Full Access"],
  ["rd-mail", "Application Mail Full Access"],
]);

describe("exchangePrincipalId", () => {
  it("path-prefixes the object id", () => {
    // A bare GUID returns NOTHING rather than failing, which is the worst
    // possible answer for this tool — the prefix is the whole test.
    expect(exchangePrincipalId("5d39cc4d-0000")).toBe(
      "/ServicePrincipals/5d39cc4d-0000",
    );
  });
});

describe("isUnknownExchangePrincipal", () => {
  // Verbatim from the DEV tenant, 2026-08-24, for a service principal with no
  // Exchange-side service principal. Note Exchange echoes the BARE object id —
  // it resolved the path prefix and then failed to find the object.
  const REAL =
    'A management role assignment policy, user, or security group couldn\'t be found with the identity "00000000-1111-2222-3333-444444444444".';

  it("recognises the message Exchange sends for a principal it has never seen", () => {
    expect(isUnknownExchangePrincipal(400, REAL)).toBe(true);
  });

  it("tolerates a typographic apostrophe and the spelled-out form", () => {
    expect(isUnknownExchangePrincipal(400, "…could not be found with…")).toBe(true);
    expect(isUnknownExchangePrincipal(400, "…couldn\u2019t be found with…")).toBe(true);
  });

  it("does NOT swallow a genuine query-shape rejection", () => {
    // The whole point of the narrow match: a filter Exchange cannot parse must
    // still reach the admin as an error.
    expect(
      isUnknownExchangePrincipal(400, "Invalid filter clause: syntax error at position 4"),
    ).toBe(false);
  });

  it("only ever applies to a 400", () => {
    // A 403 carrying similar wording is a permission problem, not an absence.
    expect(isUnknownExchangePrincipal(403, REAL)).toBe(false);
    expect(isUnknownExchangePrincipal(404, REAL)).toBe(false);
  });
});

describe("recipient-filter object ids", () => {
  // The shape a management scope narrowed to one mailbox has. The id is
  // Exchange's own recipient Guid, which differs from ExchangeGuid and from
  // ExternalDirectoryObjectId (the only one Entra knows).
  const ONE_MAILBOX = "Guid -eq 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'";

  it("pulls the ids out of a filter, deduped", () => {
    expect(guidsInFilter(ONE_MAILBOX)).toEqual([
      "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb",
    ]);
    expect(
      guidsInFilter(`${ONE_MAILBOX} -or ${ONE_MAILBOX}`),
    ).toHaveLength(1);
  });

  it("finds nothing in a filter that names no object", () => {
    // A set-valued scope needs no lookup at all — and must not trigger one.
    expect(guidsInFilter("Department -eq 'Finance'")).toEqual([]);
    expect(guidsInFilter("")).toEqual([]);
  });

  it("substitutes the mailbox and keeps what the filter tests on", () => {
    // "Guid -eq" (one mailbox) vs "Department -eq" (a set) is what the scope
    // MEANS, so replacing the whole filter with a name would lose it.
    expect(
      labelFilterGuids(
        ONE_MAILBOX,
        new Map([["aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb", "info@contoso.com"]]),
      ),
    ).toBe("Guid -eq 'info@contoso.com'");
  });

  it("matches case-insensitively — Exchange does not promise lowercase ids", () => {
    expect(
      labelFilterGuids(
        "Guid -eq 'AAAAAAAA-1111-4222-8333-BBBBBBBBBBBB'",
        new Map([["aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb", "info@contoso.com"]]),
      ),
    ).toBe("Guid -eq 'info@contoso.com'");
  });

  it("leaves an id that did not resolve exactly as it was", () => {
    // The lookup is best-effort: no Exchange consent, or an id Exchange does
    // not know, must degrade to the id rather than to an invented label.
    expect(labelFilterGuids(ONE_MAILBOX, new Map())).toBe(ONE_MAILBOX);
  });

  it("resolves only the ids it knows, in a filter naming several", () => {
    const two = `${ONE_MAILBOX} -or Guid -eq '11111111-2222-3333-4444-555555555555'`;
    expect(
      labelFilterGuids(
        two,
        new Map([["aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb", "info@contoso.com"]]),
      ),
    ).toBe(
      "Guid -eq 'info@contoso.com' -or Guid -eq '11111111-2222-3333-4444-555555555555'",
    );
  });
});

describe("buildExchangeAppRbacRows", () => {
  it("maps an organization-scoped assignment onto the exchange plane", () => {
    const [row] = buildExchangeAppRbacRows([raw()], ROLES, new Map());
    expect(row).toMatchObject({
      key: "exo-app:a1",
      plane: "exchange",
      roleId: "rd-1",
      roleName: "Application Mail.Read",
      scopeLevel: "exchangeOrganization",
      scopeId: "/",
      scopeName: "Organization",
      via: { kind: "direct" },
      state: "active-permanent",
      tier: null,
    });
  });

  it("treats a missing directoryScopeId as organization scope", () => {
    const [row] = buildExchangeAppRbacRows(
      [raw({ directoryScopeId: null })],
      ROLES,
      new Map(),
    );
    expect(row.scopeLevel).toBe("exchangeOrganization");
  });

  it("reduces an AU scope to the bare AU id so resolveAuNames can name it", () => {
    const [row] = buildExchangeAppRbacRows(
      [raw({ directoryScopeId: "/AdministrativeUnits/au-9" })],
      ROLES,
      new Map(),
    );
    expect(row.scopeLevel).toBe("administrativeUnit");
    expect(row.scopeId).toBe("au-9");
    // Left unset on purpose — the shared AU-name pass fills it in.
    expect(row.scopeName).toBeUndefined();
  });

  it("maps a single-mailbox scope to the defensive bucket, keeping the id", () => {
    const [row] = buildExchangeAppRbacRows(
      [raw({ directoryScopeId: "/Users/u-7" })],
      ROLES,
      new Map(),
    );
    expect(row.scopeLevel).toBe("other");
    expect(row.scopeId).toBe("u-7");
  });

  it("prefers appScopeId and names it from the custom-scope lookup", () => {
    const [row] = buildExchangeAppRbacRows(
      [raw({ directoryScopeId: "/", appScopeId: "scope-1" })],
      ROLES,
      new Map([["scope-1", "Finance — Department -eq 'Finance'"]]),
    );
    expect(row.scopeLevel).toBe("exchangeManagementScope");
    expect(row.scopeId).toBe("scope-1");
    expect(row.scopeName).toBe("Finance — Department -eq 'Finance'");
  });

  it("keeps an unresolvable custom scope rather than dropping the row", () => {
    // A dropped row reads as "no access granted", the one error that matters.
    const [row] = buildExchangeAppRbacRows(
      [raw({ appScopeId: "scope-x" })],
      ROLES,
      new Map(),
    );
    expect(row.scopeId).toBe("scope-x");
    expect(row.scopeName).toBeUndefined();
  });

  it("passes an unrecognised scope string through untouched", () => {
    const [row] = buildExchangeAppRbacRows(
      [raw({ directoryScopeId: "/Something/else" })],
      ROLES,
      new Map(),
    );
    expect(row).toMatchObject({ scopeLevel: "other", scopeId: "/Something/else" });
  });

  it("falls back to the role GUID when the definition did not resolve", () => {
    const [row] = buildExchangeAppRbacRows(
      [raw({ roleDefinitionId: "rd-unknown" })],
      ROLES,
      new Map(),
    );
    expect(row.roleName).toBe("rd-unknown");
    expect(row.roleDetail).toBeUndefined();
  });

  it("spells out what the two composite roles actually grant", () => {
    const rows = buildExchangeAppRbacRows(
      [
        raw({ id: "a2", roleDefinitionId: "rd-mail" }),
        raw({ id: "a3", roleDefinitionId: "rd-full" }),
      ],
      ROLES,
      new Map(),
    );
    const byRole = new Map(rows.map((r) => [r.roleName, r]));
    expect(byRole.get("Application Mail Full Access")!.roleDetail).toBe(
      "Mail.ReadWrite, Mail.Send",
    );
    // Five permissions — calendars and contacts are exactly what the role name
    // does not tell an admin.
    expect(
      byRole.get("Application Exchange Full Access")!.roleDetail!.split(", "),
    ).toHaveLength(5);
  });

  it("adds no detail line to a role that already names its permission", () => {
    // "Application Mail.Read" granting Mail.Read would repeat the role name.
    const [row] = buildExchangeAppRbacRows([raw()], ROLES, new Map());
    expect(row.roleDetail).toBeUndefined();
    expect(APPLICATION_ROLE_PERMISSIONS.get("Application Mail.Read")).toBeUndefined();
  });

  it("sorts by role name and returns nothing for no assignments", () => {
    const rows = buildExchangeAppRbacRows(
      [
        raw({ id: "z", roleDefinitionId: "rd-mail" }),
        raw({ id: "a", roleDefinitionId: "rd-1" }),
      ],
      ROLES,
      new Map(),
    );
    expect(rows.map((r) => r.roleName)).toEqual([
      "Application Mail Full Access",
      "Application Mail.Read",
    ]);
    expect(buildExchangeAppRbacRows([], ROLES, new Map())).toEqual([]);
  });
});
