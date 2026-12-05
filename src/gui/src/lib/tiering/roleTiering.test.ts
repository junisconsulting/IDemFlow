/**
 * The tier lookups behind every badge, filter and compliance check, and the generated tier data
 * pinned on junis's own decisions only (ADR 0017, spec decision 46 and the test seams): ADR
 * 0012's named Entra decisions, ADR 0018's Azure examples, and the Graph permissions the spec
 * names. Every other entry has no expected value here; its tier is reviewed as a diff.
 */
import { describe, it, expect } from "vitest";
import {
  APPLICATION_PERMISSIONS,
  AZURE_ROLES,
  ENTRA_ROLES,
  MICROSOFT_GRAPH_APP_ID,
  TAKEOVER_PRECONDITIONS,
  applicationPermissionEntry,
  applicationPermissionTier,
  azureRoleControlsOrTakesOver,
  azureRoleEntry,
  azureRoleLevel,
  entraRoleEntry,
  entraRoleTier,
  openedBy,
} from "@/lib/tiering/roleTiering";

const SHAREPOINT_APP_ID = "00000003-0000-0ff1-ce00-000000000000";

describe("the tier data", () => {
  // The JSON is cast to its entry types, so this is what keeps a generated or hand-edited file honest.
  it("carries exactly the documented fields, a valid tier per kind, an explanation and unique ids", () => {
    const common = ["id", "name", "description", "documentationUri", "explanation"];
    const check = (entries: readonly object[], required: string[], optional: string[], valid: (e: Record<string, unknown>) => boolean) => {
      for (const e of entries as Record<string, unknown>[]) {
        expect(Object.keys(e).filter((k) => ![...common, ...required, ...optional].includes(k))).toEqual([]);
        expect([...common, ...required].filter((k) => !(k in e))).toEqual([]);
        expect([e.name, valid(e)]).toEqual([e.name, true]);
        expect((e.explanation as unknown[]).length).toBeGreaterThan(0);
      }
      const ids = (entries as { id: string; resourceAppId?: string }[]).map((e) => `${e.resourceAppId ?? ""}/${e.id.toLowerCase()}`);
      expect(ids.length).toBe(new Set(ids).size);
    };
    const tier = (e: Record<string, unknown>) => e.tier === null || ["t0", "t1", "t2"].includes(e.tier as string);
    check(ENTRA_ROLES, ["tier"], ["sensitiveDataAccess", "takeoverPreconditions"], tier);
    check(APPLICATION_PERMISSIONS, ["resourceAppId", "tier"], ["sensitiveDataAccess", "takeoverPreconditions"], tier);
    check(AZURE_ROLES, ["level", "canTakeOverIdentity"], [], (e) => ["0", "1", "2"].includes(e.level as string));
  });

  it("names takeover preconditions only on T1 entries, from the known ones only", () => {
    for (const e of [...ENTRA_ROLES, ...APPLICATION_PERMISSIONS].filter((x) => x.takeoverPreconditions)) {
      expect([e.name, e.tier]).toEqual([e.name, "t1"]);
      expect(e.takeoverPreconditions!.filter((p) => !TAKEOVER_PRECONDITIONS.includes(p))).toEqual([]);
    }
  });
});

describe("Entra roles", () => {
  it("resolves by role template id, case-insensitively, and answers null for a role not in the data", () => {
    expect(entraRoleTier("62E90394-69F5-4237-9190-012177145E10")).toBe("t0"); // Global Administrator
    expect(entraRoleTier("ffffffff-0000-0000-0000-000000000000")).toBeNull();
  });

  // ADR 0012's decisions with a reason (spec decision 46): the 30 moved roles and those kept on purpose.
  const PINNED: [string, string, "t0" | "t1" | "t2"][] = [
    ["9360feb5-f418-4baa-8175-e2a00bac4301", "Directory Writers", "t1"],
    ["fdd7a751-b60b-444a-984c-02652fe8fa1c", "Groups Administrator", "t1"],
    ["29232cdf-9323-42fd-ade2-1d097af3e4de", "Exchange Administrator", "t1"],
    ["f28a1f50-f6e7-4571-818b-6a12f2af6b6c", "SharePoint Administrator", "t1"],
    ["99009c4a-3b3f-4957-82a9-9d35e12db77e", "SharePoint Advanced Management Administrator", "t1"],
    ["69091246-20e8-4a56-aa4d-066075b2a7a8", "Teams Administrator", "t1"],
    ["810a2642-a034-447f-a5e8-41beaa378541", "Yammer Administrator", "t1"],
    ["11451d60-acb2-45eb-a7d6-43d0f0125c13", "Windows 365 Administrator", "t1"],
    ["b5a8dcf3-09d5-43a9-a639-8e29ef291470", "Knowledge Administrator", "t1"],
    ["59d46f88-662b-457b-bceb-5c3809e5908f", "Lifecycle Workflows Administrator", "t1"],
    ["744ec460-397e-42ad-a462-8b3f9747a02c", "Knowledge Manager", "t1"],
    ["fe930be7-5e62-47db-91af-98c3a49a38b1", "User Administrator", "t1"],
    ["45d8d3c5-c802-45c6-b32a-1d70b5e1e86e", "Identity Governance Administrator", "t1"],
    ["c4e39bd9-1100-46d3-8c65-fb160da0071f", "Authentication Administrator", "t1"],
    ["e3973bdf-4987-49ae-837a-ba8e231c7286", "Azure DevOps Administrator", "t1"],
    ["b6a27b2b-f905-4b2e-81b5-0d90e0ef1fdb", "Entra Backup Administrator", "t1"],
    ["ecb2c6bf-0ab6-418e-bd87-7986f8d63bbe", "Attribute Provisioning Administrator", "t1"],
    ["25a516ed-2fa0-40ea-a2d0-12923a21473a", "Authentication Extensibility Administrator", "t1"],
    ["31392ffb-586c-42d1-9346-e59415a2cc4e", "Exchange Recipient Administrator", "t1"],
    ["3f1acade-1e04-4fbc-9b69-f0302cd84aef", "Edge Administrator", "t1"],
    ["2b745bdf-0803-4d80-aa65-822c4493daac", "Office Apps Administrator", "t1"],
    ["eb1f4a8d-243a-41f0-9fbd-c7cdf6c5ef7c", "Insights Administrator", "t1"],
    ["4a5d8f65-41da-4de4-8968-e035b65339cf", "Reports Reader", "t1"],
    ["74ef975b-6605-40af-a5d2-b9539d836353", "Kaizala Administrator", "t2"],
    ["e48398e2-f4bb-4074-8f31-4586725e205b", "Organizational Messages Approver", "t2"],
    ["507f53e4-4e52-4077-abd3-d2e1558b6ea2", "Organizational Messages Writer", "t2"],
    ["024906de-61e5-49c8-8572-40335f1e0e10", "People Administrator", "t2"],
    ["3d762c5a-1b6c-493f-843e-55a3b42923d4", "Teams Devices Administrator", "t2"],
    ["1076ac91-f3d9-41a7-a339-dcdf5f480acc", "Teams Reader", "t2"],
    ["92b086b3-e367-4ef2-b869-1de128fb986e", "Viva Goals Administrator", "t2"],
    ["3a2c62db-5318-420d-8d74-23affee5d9d5", "Intune Administrator", "t0"],
    ["4ba39ca4-527c-499a-b93d-d9b492c50246", "Partner Tier1 Support", "t0"],
    ["8329153b-31d0-4727-b945-745eb3bc5f31", "Domain Name Administrator", "t0"],
    ["be2f45a1-457d-42af-a067-6ec1fa63bc45", "External Identity Provider Administrator", "t0"],
    ["d2562ede-74db-457e-a7b6-544e236ebb61", "AI Administrator", "t0"],
    ["db506228-d27e-4b7d-95e5-295956d6615f", "Agent ID Administrator", "t0"],
    ["9f06204d-73c1-4d4c-880a-6edb90606fd8", "Microsoft Entra Joined Device Local Administrator", "t1"],
    ["7698a772-787b-4ac8-901f-60d6b08affd2", "Cloud Device Administrator", "t1"],
  ];
  it.each(PINNED)("keeps ADR 0012's tier for %s (%s)", (id, _name, tier) => {
    expect(entraRoleTier(id)).toBe(tier);
  });

  it("keeps ADR 0012's takeover preconditions", () => {
    const pre = (id: string) => entraRoleEntry(id)?.takeoverPreconditions ?? [];
    expect(pre("fdd7a751-b60b-444a-984c-02652fe8fa1c")).toContain("azureGroup"); // Groups Administrator
    expect(pre("fe930be7-5e62-47db-91af-98c3a49a38b1")).toEqual(expect.arrayContaining(["azureGroup", "accessPackage"])); // User Administrator
    expect(pre("45d8d3c5-c802-45c6-b32a-1d70b5e1e86e")).toContain("accessPackage"); // Identity Governance Administrator
    expect(pre("c4e39bd9-1100-46d3-8c65-fb160da0071f")).toContain("ownedApp"); // Authentication Administrator
    expect(pre("e3973bdf-4987-49ae-837a-ba8e231c7286")).toContain("devOpsPipeline"); // Azure DevOps Administrator
    expect(pre("b6a27b2b-f905-4b2e-81b5-0d90e0ef1fdb")).toContain("recentRevocation"); // Entra Backup Administrator
  });
});

describe("application permissions", () => {
  it("resolves by resource appId plus app role id, or by name within that resource", () => {
    expect(applicationPermissionTier(MICROSOFT_GRAPH_APP_ID, { id: "9E3F62CF-CA93-4989-B6CE-BF83C28F9FE8" })).toBe("t0"); // RoleManagement.ReadWrite.Directory
    expect(applicationPermissionEntry(MICROSOFT_GRAPH_APP_ID, { name: "directory.read.all" })?.id).toBe("7ab1d382-f21e-4acd-a863-ba3e13f7da61");
  });

  it("never tiers the same name on another API, and answers undefined when the API could not be read", () => {
    expect(applicationPermissionTier(SHAREPOINT_APP_ID, { name: "Sites.FullControl.All" })).toBeNull();
    expect(applicationPermissionTier(MICROSOFT_GRAPH_APP_ID, { name: "Not.A.Permission" })).toBeNull();
    expect(applicationPermissionTier(undefined, { id: "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8" })).toBeUndefined();
  });

  it("rates Group.ReadWrite.All and GroupMember.ReadWrite.All T1 with azureGroup (spec decision 21)", () => {
    for (const id of ["62a82d76-70ea-41e2-9197-370581804d09", "dbaae8cf-10b5-4b86-a4a1-f871c94c6695"]) {
      expect(applicationPermissionEntry(MICROSOFT_GRAPH_APP_ID, { id })).toMatchObject({ tier: "t1", takeoverPreconditions: expect.arrayContaining(["azureGroup"]) });
    }
    expect(openedBy("azureGroup").permissions).toEqual(expect.arrayContaining(["Group.ReadWrite.All", "GroupMember.ReadWrite.All"]));
  });

  it("rates DeviceManagementApps.ReadWrite.All T0 through Intune apps, not through PATCH /users/{id} (spec decision 15)", () => {
    const e = applicationPermissionEntry(MICROSOFT_GRAPH_APP_ID, { id: "78145de6-330d-4800-a6ce-494ff2d33d07" });
    expect(e?.explanation[0]).toMatchObject({ rule: "t0:takesOverAccounts", matched: ["permission DeviceManagementApps.ReadWrite.All"] });
  });

  it("rates Mail.ReadBasic.All as reaching sensitive data (subjects and senders of others' mail)", () => {
    expect(applicationPermissionEntry(MICROSOFT_GRAPH_APP_ID, { id: "693c5e45-0940-467d-9b8a-1022fb9d42ef" })?.sensitiveDataAccess).toBe(true);
  });
});

describe("Azure roles (ADR 0018)", () => {
  const LEVELS: [string, string, "0" | "1" | "2"][] = [
    ["8e3af657-a8ff-443c-a75c-2fe8c4bcb635", "Owner", "0"],
    ["18d7d88d-d35e-4fb5-a5c3-7773c20a72d9", "User Access Administrator", "0"],
    ["f58310d9-a9f6-439a-9e8d-f62e7b41a168", "Role Based Access Control Administrator", "0"],
    ["b24988ac-6180-42a0-ab88-20f7382dd24c", "Contributor", "1"],
    ["9980e02c-c2be-4d73-94e8-173b1dc7cf3c", "Virtual Machine Contributor", "1"],
    ["4633458b-17de-408a-b874-0445c86b69e6", "Key Vault Secrets User", "1"],
    ["2a2b9908-6ea1-4ae2-8e65-a410df84e7d1", "Storage Blob Data Reader", "1"],
    ["8b54135c-b56d-4d72-a534-26097cfdc8d8", "Key Vault Data Access Administrator", "1"],
    ["acdd72a7-3385-48ef-bd42-f606fba81ae7", "Reader", "2"],
    ["43d0d8ad-25c7-4714-9337-8ba259a9fe05", "Monitoring Reader", "2"],
  ];
  it.each(LEVELS)("rates %s (%s) at level %s", (id, _name, level) => {
    expect(azureRoleLevel(id)).toBe(level);
  });

  it("accepts a full ARM role definition path and answers null for a custom role", () => {
    expect(azureRoleLevel("/subscriptions/x/providers/Microsoft.Authorization/roleDefinitions/8e3af657-a8ff-443c-a75c-2fe8c4bcb635")).toBe("0");
    expect(azureRoleLevel("ffffffff-0000-0000-0000-000000000000")).toBeNull();
  });

  it("counts Contributor and Key Vault Secrets User for T0 Protection, Storage Blob Data Reader and Reader not (decisions 30, 31)", () => {
    expect(azureRoleControlsOrTakesOver("b24988ac-6180-42a0-ab88-20f7382dd24c")).toBe(true);
    expect(azureRoleEntry("4633458b-17de-408a-b874-0445c86b69e6")?.canTakeOverIdentity).toBe(true);
    expect(azureRoleControlsOrTakesOver("2a2b9908-6ea1-4ae2-8e65-a410df84e7d1")).toBe(false);
    expect(azureRoleControlsOrTakesOver("acdd72a7-3385-48ef-bd42-f606fba81ae7")).toBe(false);
  });
});
