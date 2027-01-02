/**
 * The tenant configuration export, fed by a real all-categories verify run
 * over a fake Microsoft Graph — the same seam the Drift Overview uses.
 */

import { describe, it, expect } from "vitest";
import { getPimConfigForTier } from "@/config/tieringConfig";
import {
  buildConfigExport,
  configExportFilename,
  type ConfigExportEntry,
  type ConfigExportMeta,
  type ConfigExportOutcome,
} from "@/lib/baselines/configExport";
import { CATEGORY_BY_ID, POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import { verifyAllCategories } from "@/lib/baselines/verifyAllCategories";
import { DEFAULT_CA_NAMING_SCHEMA } from "@/lib/eam/caNaming";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { BaselinePosture } from "@/types/baselines";
import type { CaTenantGovernance } from "@/types/caGovernance";

const META: ConfigExportMeta = {
  exportedAt: "2026-11-03T10:00:00.000Z",
  idemflowVersion: "9.9.9",
  tenant: { id: "00000000-0000-4000-8000-0000000000aa", displayName: "Contoso" },
};

/** The posture a category verifies when the instance chose none. */
function defaultPosture(categoryId: string): BaselinePosture {
  const category = CATEGORY_BY_ID[categoryId];
  return category.postures.find((p) => p.id === category.defaultPostureId)!;
}

const AUTHZ = defaultPosture("tenant-authz").resources[0];
const FIDO2 = defaultPosture("auth-methods").resources.find((r) => r.displayName === "FIDO2")!;

// Two drifts, one of them nested beside a live sibling Apply must keep.
const AUTHZ_LIVE = {
  "@odata.context": "https://graph.microsoft.com/v1.0/$metadata#policies/authorizationPolicy/$entity",
  id: "authorizationPolicy",
  ...AUTHZ.desired,
  blockMsolPowerShell: false,
  defaultUserRolePermissions: {
    ...(AUTHZ.desired.defaultUserRolePermissions as Record<string, unknown>),
    allowedToCreateApps: true,
    allowedToReadOtherUsers: true,
  },
};
const FIDO2_LIVE = { id: "Fido2", ...FIDO2.desired, state: "disabled" };
const CA_POLICY = {
  id: "policy-1",
  displayName: "CA001-GLB-BlockLegacyAuth",
  state: "enabled",
  conditions: { users: { excludeUsers: [], excludeGroups: [] } },
  grantControls: null,
  sessionControls: null,
};
// Policy ids in the shape the PIM check's parser reads a role from (see
// pimPolicyParser): Global Administrator (T0 in the tier data, its id in
// another case) and Global Reader (T1).
const PIM_T0 = {
  id: "Directory_tenant_62E90394-69F5-4237-9190-012177145E10",
  scopeId: "/",
  rules: [],
};
const PIM_T1 = {
  id: "Directory_tenant_f2ef992c-3afb-46b9-b7cf-a126ee74c451",
  scopeId: "/",
  rules: [],
};
const PIM_UNCLASSIFIED = { id: "Directory_tenant_unclassified", scopeId: "/", rules: [] };

/** A JSON 200 response — the shape the real graphFetch hands back. */
function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

/**
 * A tenant with drift in the authorization policy and FIDO2, a built-in
 * authentication strength that drifts but cannot be written, one CA
 * policy, two classified PIM roles, no cross-tenant default
 * (404), and every other authentication method refused (403).
 */
const tenantGraph: GraphFetch = async (endpoint) => {
  if (endpoint === "/policies/authorizationPolicy") return ok(AUTHZ_LIVE);
  if (endpoint === FIDO2.graphEndpoint) return ok(FIDO2_LIVE);
  if (endpoint.startsWith("/policies/authenticationStrengthPolicies/")) {
    return ok({ id: "00000000-0000-0000-0000-000000000004", displayName: "Renamed", allowedCombinations: [] });
  }
  if (endpoint.startsWith("/identity/conditionalAccess/policies")) return ok({ value: [CA_POLICY] });
  if (endpoint.startsWith("/policies/roleManagementPolicies")) {
    return ok({ value: [PIM_T0, PIM_T1, PIM_UNCLASSIFIED] });
  }
  if (endpoint === "/policies/crossTenantAccessPolicy/default") throw new GraphApiError(404, null);
  throw new GraphApiError(403, null);
};

const CA_CONFIG: CaTenantGovernance = { namingSchema: DEFAULT_CA_NAMING_SCHEMA };

/** One verify run over `graph`, exported. */
async function exportRun(
  graph: GraphFetch = tenantGraph,
  options: {
    caConfig?: CaTenantGovernance;
    activePostureIds?: Record<string, string>;
    verifiedOnKnownChoices?: boolean;
  } = {},
): Promise<ConfigExportOutcome> {
  const entries = await verifyAllCategories(graph, {
    activePostureIds: options.activePostureIds ?? {},
    overridesFor: () => ({}),
    caConfig: options.caConfig ?? CA_CONFIG,
  });
  return buildConfigExport(
    { entries, verifiedOnKnownChoices: options.verifiedOnKnownChoices ?? true },
    META,
  );
}

/** The file's entries, failing the test when there is no file. */
async function exportedEntries(): Promise<ConfigExportEntry[]> {
  const outcome = await exportRun();
  if (outcome.kind !== "file") throw new Error(`expected a file, got ${outcome.kind}`);
  return outcome.file.resources;
}

function entryNamed(entries: ConfigExportEntry[], displayName: string): ConfigExportEntry {
  const entry = entries.find((e) => e.displayName === displayName);
  if (!entry) throw new Error(`no entry "${displayName}"`);
  return entry;
}

describe("buildConfigExport — the file", () => {
  it("carries the header and one entry per resource, in catalog order", async () => {
    const outcome = await exportRun();
    if (outcome.kind !== "file") throw new Error(outcome.kind);
    const { resources, ...header } = outcome.file;
    expect(header).toEqual({ format: "idemflow-tenant-config", formatVersion: 1, ...META });

    const expected = POSTURE_CATALOG.flatMap((c) =>
      defaultPosture(c.id).resources.map((r) => [c.id, r.displayName]),
    );
    expect(resources.map((e) => [e.category, e.displayName])).toEqual(expected);
    expect(outcome.unreadable).toBe(resources.filter((e) => e.status === "error").length);
    expect(outcome.unreadable).toBeGreaterThan(0);
  });

  it("puts a drifted singleton's Graph object next to its desired state, with Apply's body", async () => {
    const authz = entryNamed(await exportedEntries(), AUTHZ.displayName);
    expect(authz).toMatchObject({
      category: "tenant-authz",
      posture: "hardened",
      graphEndpoint: "/policies/authorizationPolicy",
      desiredSchema: "graph",
      status: "drifts",
      desired: AUTHZ.desired,
      actual: AUTHZ_LIVE,
    });
    // The nested key goes out merged onto the live state, as Apply sends it.
    expect(authz.patch).toEqual({
      blockMsolPowerShell: true,
      defaultUserRolePermissions: {
        ...AUTHZ_LIVE.defaultUserRolePermissions,
        allowedToCreateApps: false,
      },
    });
    expect(authz.drifts).toEqual([
      { propertyName: "blockMsolPowerShell", desiredValue: true, currentValue: false },
      {
        propertyName: "defaultUserRolePermissions.allowedToCreateApps",
        desiredValue: false,
        currentValue: true,
      },
    ]);
    expect(authz).not.toHaveProperty("odataType");
    expect(authz).not.toHaveProperty("error");
  });

  it("adds @odata.type to the patch of a polymorphic resource", async () => {
    const fido2 = entryNamed(await exportedEntries(), "FIDO2");
    expect(fido2.odataType).toBe(FIDO2.odataType);
    expect(fido2.patch).toEqual({ state: "enabled", "@odata.type": FIDO2.odataType });
  });

  it("gives a patch only to drifted singletons Apply writes", async () => {
    const entries = await exportedEntries();
    const strength = entryNamed(entries, "Phishing-resistant MFA (built-in)");
    expect(strength.status).toBe("drifts");
    expect(strength).not.toHaveProperty("patch");
    for (const e of entries.filter((x) => x.status !== "drifts" || x.desiredSchema === "idemflow")) {
      expect(e).not.toHaveProperty("patch");
    }
  });

  it("exports a resource that does not exist with actual: null", async () => {
    const entries = await exportedEntries();
    const crossTenant = entries.find((e) => e.category === "external-collab")!;
    expect(crossTenant).toMatchObject({ status: "missing", actual: null });
    expect(crossTenant).not.toHaveProperty("drifts");
  });

  it("exports an unreadable resource with its reason and no live state", async () => {
    const sms = entryNamed(await exportedEntries(), "SMS");
    expect(sms.status).toBe("error");
    expect(sms.error).toEqual(expect.any(String));
    expect(sms.desired).toEqual({ state: "disabled" });
    expect(sms).not.toHaveProperty("actual");
    expect(sms).not.toHaveProperty("drifts");
  });
});

describe("buildConfigExport — Conditional Access and PIM", () => {
  it("gives each CA check its own part of the desired state and the whole policy list", async () => {
    const ca = (await exportedEntries()).filter((e) => e.category === "conditional-access");
    expect(ca.map((e) => e.desired)).toEqual([
      { breakGlassUserIds: [] },
      { snapshot: null },
      { namingSchema: DEFAULT_CA_NAMING_SCHEMA },
    ]);
    for (const e of ca) {
      expect(e.desiredSchema).toBe("idemflow");
      expect(e.actual).toEqual([CA_POLICY]);
    }
    // No break-glass accounts and no snapshot are "missing", yet the list was read.
    expect(ca.slice(0, 2).map((e) => e.status)).toEqual(["missing", "missing"]);
    // The naming verdict names the policy, so a script needs no IDemFlow logic.
    expect(ca[2].drifts?.map((d) => d.propertyName)).toEqual([CA_POLICY.displayName]);
  });

  it("gives each PIM tier its PIM target and the raw policies of its own roles", async () => {
    const pim = (await exportedEntries()).filter((e) => e.category === "pim-tier-compliance");
    expect(pim.map((e) => e.desired)).toEqual(
      ["t0", "t1", "t2"].map((t) => getPimConfigForTier(t)),
    );
    expect(pim.map((e) => e.desiredSchema)).toEqual(["idemflow", "idemflow", "idemflow"]);
    expect(pim.map((e) => e.actual)).toEqual([[PIM_T0], [PIM_T1], []]);
  });
});

describe("buildConfigExport — Application Policies", () => {
  it("exports the compared resources as IDemFlow rules, the consent workflow as Graph values, none with a patch", async () => {
    const entries = (await exportedEntries()).filter((e) => e.category === "app-policies");
    expect(entries.map((e) => e.desiredSchema)).toEqual(["idemflow", "idemflow", "graph"]);
    expect(entries.every((e) => e.patch === undefined)).toBe(true);
  });
});

describe("buildConfigExport — when there is no file", () => {
  it("holds the export when the posture choices were not known", async () => {
    const outcome = await exportRun(tenantGraph, { verifiedOnKnownChoices: false });
    expect(outcome.kind).toBe("held");
  });

  it("holds the export when the CA governance store was not read", async () => {
    const sentence = "CA governance unreadable — refused.";
    const outcome = await exportRun(tenantGraph, {
      caConfig: { namingSchema: DEFAULT_CA_NAMING_SCHEMA, unreadable: sentence },
    });
    expect(outcome).toEqual({ kind: "held", reason: sentence });
  });

  it("writes no file when nothing could be read", async () => {
    const offline: GraphFetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const outcome = await exportRun(offline);
    expect(outcome.kind).toBe("nothing-read");
    if (outcome.kind === "nothing-read") expect(outcome.reason).toEqual(expect.any(String));
  });

  it("lists a category without results as one error entry", async () => {
    const outcome = await exportRun(tenantGraph, { activePostureIds: { "tenant-authz": "gone" } });
    if (outcome.kind !== "file") throw new Error(outcome.kind);
    expect(outcome.file.resources[0]).toEqual({
      category: "tenant-authz",
      posture: "gone",
      status: "error",
      error: 'Posture "gone" not found in catalog.',
    });
  });
});

describe("configExportFilename", () => {
  it("names the domain and the local date", () => {
    expect(configExportFilename("contoso.com", new Date(2026, 0, 5, 23, 30))).toBe(
      "idemflow-config-contoso.com-2026-01-05.json",
    );
  });
});
