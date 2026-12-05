import { describe, it, expect } from "vitest";
import { buildAccessPdf } from "@/lib/access/accessPdf";
import type { AccessReportMeta } from "@/lib/access/accessExport";
import type { AccessResult } from "@/types/access";

const result: AccessResult = {
  principal: {
    id: "id-1",
    displayName: "Test User",
    userPrincipalName: "test@contoso.de",
    kind: "user",
  },
  entra: [
    {
      key: "e1",
      plane: "entra",
      roleId: "62e90394-69f5-4237-9190-012177145e10",
      roleName: "Global Administrator",
      scopeLevel: "tenant",
      scopeId: "/",
      via: { kind: "direct" },
      state: "active-permanent",
      tier: "t0",
    },
  ],
  // An Azure role and a Key Vault access policy: their tier cells exercise the
  // wide Azure column and its "·" / "—" glyphs.
  azure: [
    {
      key: "a1",
      plane: "azure",
      roleId: "acdd72a7-3385-48ef-bd42-f606fba81ae7",
      roleName: "Reader",
      scopeLevel: "subscription",
      scopeId: "/subscriptions/s",
      via: { kind: "direct" },
      state: "active-permanent",
      tier: null,
    },
    {
      key: "kv-policy:v:id-1",
      plane: "azure",
      roleId: "keyvault-access-policy:/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv",
      roleName: "Access policy: Secrets: get",
      scopeLevel: "resource",
      scopeId: "/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv",
      via: { kind: "direct" },
      state: "active-permanent",
      tier: null,
    },
  ],
  exchange: [],
  exchangeInherited: {
    roleGroup: "Organization Management",
    directoryRoles: ["Global Administrator"],
    roleCount: 40,
  },
  sharepoint: [],
  fabric: [],
  defender: [],
  billing: [],
  appPermissions: [],
  credentials: [],
  applicationUnreadable: false,
  pimStatus: "ok",
  signInActivity: null,
  activityDiagnostics: [],
  delegatedGrants: [],
  ownership: [],
  groupMemberships: [],
};

const meta: AccessReportMeta = {
  principalDisplayName: "Test User",
  principalSubtitle: "test@contoso.de",
  principalId: "id-1",
  principalKind: "user",
  tenantName: "Contoso",
  tenantId: "tid-1",
  generatedAt: new Date(0),
};

describe("buildAccessPdf", () => {
  it("produces a non-trivial PDF byte stream", async () => {
    const doc = await buildAccessPdf(result, meta);
    const bytes = new Uint8Array(doc.output("arraybuffer") as ArrayBuffer);
    const header = String.fromCharCode(...bytes.slice(0, 5));
    expect(header).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1000);
  });
});

describe("buildAccessPdf columns", () => {
  it("keeps whole words in the other columns when a row carries a long link", async () => {
    // Seen live 2026-12-04: an unbreakable URL took the table's width and split "Contributor" mid-word.
    const rg = "/subscriptions/0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0/resourceGroups/zz-inttest-rg";
    const doc = await buildAccessPdf(
      {
        ...result,
        entra: [],
        azure: [
          { ...result.azure[0], roleName: "Contributor", scopeLevel: "resourceGroup", scopeId: rg },
          // A convention group name has no break point either.
          { ...result.azure[0], key: "a2", roleName: "Storage Blob Data Contributor", scopeLevel: "resourceGroup", scopeId: rg,
            via: { kind: "group", groupId: "g", groupName: "grp-az-lz-payments-prod-owner" } },
        ],
      },
      meta,
    );
    const out = doc.output();
    for (const cell of ["Contributor", "Direct", "Active", "Storage Blob Data", "Contributor"]) expect(out).toContain(`(${cell}) Tj`);
    expect(out).not.toMatch(/\((Contr|Contrib|Co|Data Co)\) Tj/);
  });

  it("keeps whole words in the owned objects table when a name carries an appId", async () => {
    const app = {
      key: "o1", kind: "servicePrincipal" as const, objectId: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f1",
      displayName: "zz-inttest-payments-reconciliation-worker", appId: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f2",
      notes: "Reconciles the payment exports every night", status: "enabled" as const,
      privilegeTier: "t0" as const, privilegeReasons: ["Application.ReadWrite.All", "RoleManagement.ReadWrite.Directory"],
    };
    const doc = await buildAccessPdf({ ...result, ownership: [app, { ...app, key: "o2", kind: "appRegistration" as const }] }, meta);
    const out = doc.output();
    for (const cell of ["Service principal", "App registration", "Enabled", "RoleManagement.ReadWrite.Directory"]) expect(out).toContain(`${cell}) Tj`);
    expect(out).not.toMatch(/\((Service|App|Enab|Ena)\) Tj|\(oleManagement/);
  });
});
