import { describe, expect, it } from "vitest";
import { admittedT0Permissions, consentPolicyIds, judgeCustomRole, type ConsentPolicy, type PolicyRead } from "@/lib/tiering/customRoleTier";

const GRAPH = "00000003-0000-0000-c000-000000000000";
const ROLE_MGMT_RW = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8"; // RoleManagement.ReadWrite.Directory, T0
const USER_READ_ALL = "df021288-bdef-4463-88db-98f22de89214"; // User.Read.All, T2
const ANY_APP = { permissionType: "application", resourceApplication: "any", permissions: ["all"] };

/** The built-in policies as the DEV tenant returned them on 2026-12-02 (client conditions kept on the excludes, where they count). */
const COMPANY_ADMIN: ConsentPolicy = {
  id: "microsoft-company-admin",
  displayName: "Microsoft company admin",
  includes: [ANY_APP, { permissionType: "delegated", resourceApplication: "any", permissions: ["all"] }],
  excludes: [],
};
const DEFAULT_CLIENT = {
  clientApplicationIds: ["all"],
  clientApplicationTenantIds: ["all"],
  clientApplicationPublisherIds: ["all"],
  clientApplicationsFromVerifiedPublisherOnly: false,
  permissionClassification: "all",
};
const APPLICATION_ADMIN: ConsentPolicy = {
  id: "microsoft-application-admin",
  includes: [ANY_APP, { permissionType: "delegated", resourceApplication: "any", permissions: ["all"] }],
  excludes: [
    { permissionType: "application", resourceApplication: GRAPH, permissions: ["all"], ...DEFAULT_CLIENT },
    { permissionType: "application", resourceApplication: "00000002-0000-0000-c000-000000000000", permissions: ["all"], ...DEFAULT_CLIENT },
  ],
};

const role = (...actions: string[]) => ({ id: "r1", displayName: "Consent delegate", rolePermissions: [{ allowedResourceActions: actions }] });
const forAll = (policy: string) => `microsoft.directory/servicePrincipals/managePermissionGrantsForAll.${policy}`;
const reads = (entries: Record<string, PolicyRead>) => new Map(Object.entries(entries));

describe("admittedT0Permissions", () => {
  it("admits every T0 Graph application permission under the company-admin policy", () => {
    expect(admittedT0Permissions(COMPANY_ADMIN)).toBe("all");
  });

  it("admits none under the application-admin policy, which excludes Graph application permissions", () => {
    expect(admittedT0Permissions(APPLICATION_ADMIN)).toEqual([]);
  });

  it("names the T0 permissions a narrow policy admits, and ignores the non-T0 ones", () => {
    const narrow = { id: "p", includes: [{ permissionType: "application", resourceApplication: GRAPH, permissions: [ROLE_MGMT_RW, USER_READ_ALL] }] };
    expect(admittedT0Permissions(narrow)).toEqual(["RoleManagement.ReadWrite.Directory"]);
  });

  it("ignores conditions on the client app (decision 3)", () => {
    const narrowedClient = {
      id: "p",
      includes: [
        {
          ...ANY_APP,
          clientApplicationIds: ["22222222-2222-2222-2222-222222222222"],
          clientApplicationTenantIds: ["11111111-1111-1111-1111-111111111111"],
          clientApplicationsFromVerifiedPublisherOnly: true,
          certifiedClientApplicationsOnly: true,
        },
      ],
    };
    expect(admittedT0Permissions(narrowedClient)).toBe("all");
  });

  it("admits every T0 Graph application permission under the verified-publisher policy, in the shape DEV returned", () => {
    // Two includes: a client from a verified publisher, or a client registered in the home tenant (placeholder id).
    const verified = {
      id: "microsoft-all-application-permissions-verified",
      includes: [
        { ...ANY_APP, clientApplicationsFromVerifiedPublisherOnly: true },
        { ...ANY_APP, clientApplicationTenantIds: ["11111111-1111-1111-1111-111111111111"] },
      ],
      excludes: [],
    };
    expect(admittedT0Permissions(verified)).toBe("all");
  });

  it("does not count delegated permissions or another API", () => {
    expect(admittedT0Permissions({ id: "p", includes: [{ permissionType: "delegated", resourceApplication: "any", permissions: ["all"] }] })).toEqual([]);
    expect(admittedT0Permissions({ id: "p", includes: [{ permissionType: "application", resourceApplication: "00000002-0000-0000-c000-000000000000", permissions: ["all"] }] })).toEqual([]);
  });

  it("lets an exclude remove exactly the permission it names", () => {
    const policy = { id: "p", includes: [ANY_APP], excludes: [{ permissionType: "application", resourceApplication: GRAPH, permissions: [ROLE_MGMT_RW] }] };
    const admitted = admittedT0Permissions(policy);
    expect(admitted).not.toBe("all");
    expect(admitted).not.toContain("RoleManagement.ReadWrite.Directory");
    expect((admitted as string[]).length).toBeGreaterThan(0);
  });

  it("keeps a permission admitted when the exclude naming it is narrowed to some clients (decision 27)", () => {
    const narrowed = [
      { clientApplicationIds: ["22222222-2222-2222-2222-222222222222"] },
      { clientApplicationTenantIds: ["11111111-1111-1111-1111-111111111111"] },
      { clientApplicationsFromVerifiedPublisherOnly: true },
    ];
    for (const client of narrowed) {
      const policy = { id: "p", includes: [ANY_APP], excludes: [{ permissionType: "application", resourceApplication: GRAPH, permissions: [ROLE_MGMT_RW], ...client }] };
      expect(admittedT0Permissions(policy)).toBe("all");
    }
  });
});

describe("judgeCustomRole", () => {
  it("rates a role T0 through the company-admin policy, matching the action in any case", () => {
    const verdict = judgeCustomRole(role(forAll("microsoft-company-admin").toUpperCase()), reads({ "MICROSOFT-COMPANY-ADMIN": { policy: COMPANY_ADMIN } }));
    expect(verdict.tier).toBe("t0");
    expect(verdict.reason).toContain("any Microsoft Graph application permission");
    expect(verdict.reason).toContain("'Microsoft company admin'");
  });

  it("lists at most five permissions and counts the rest", () => {
    const many = { id: "p", displayName: "Many", includes: [ANY_APP], excludes: [{ permissionType: "application", resourceApplication: GRAPH, permissions: [ROLE_MGMT_RW] }] };
    expect(judgeCustomRole(role(forAll("p")), reads({ p: { policy: many } })).reason).toMatch(/and \d+ more through/);
  });

  it("leaves a role without a consent action Unclassified without reading anything", () => {
    expect(judgeCustomRole(role("microsoft.directory/users/basic/update"), reads({}))).toMatchObject({ tier: null, reason: "No tenant-wide consent action." });
    expect(consentPolicyIds(role("microsoft.directory/servicePrincipals/managePermissionGrantsForSelf.x"))).toEqual([]);
  });

  it("leaves a role Unclassified when its policy admits no T0 Graph application permission or no longer exists", () => {
    expect(judgeCustomRole(role(forAll("microsoft-application-admin")), reads({ "microsoft-application-admin": { policy: APPLICATION_ADMIN } })).tier).toBeNull();
    expect(judgeCustomRole(role(forAll("gone")), reads({ gone: { gone: true } }))).toMatchObject({ tier: null, reason: "The consent policy gone no longer exists." });
  });

  it("is Unknown when a policy could not be read, unless another readable one already makes it T0", () => {
    expect(judgeCustomRole(role(forAll("p")), reads({ p: { unreadable: "403" } })).tier).toBeUndefined();
    expect(judgeCustomRole(role(forAll("p")), reads({})).tier).toBeUndefined();
    const both = role(forAll("p"), forAll("microsoft-company-admin"));
    expect(judgeCustomRole(both, reads({ p: { unreadable: "403" }, "microsoft-company-admin": { policy: COMPANY_ADMIN } })).tier).toBe("t0");
  });
});
