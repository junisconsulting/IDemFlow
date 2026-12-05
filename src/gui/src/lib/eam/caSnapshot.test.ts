import { describe, it, expect } from "vitest";
import {
  diffCaSnapshot,
  normalizeCaPolicy,
  parseCaSnapshotUpload,
  type SnapshotEntry,
} from "@/lib/eam/caSnapshot";

// Synthetic ids and values throughout; only the SHAPE follows a portal
// export (suffixed @odata.context keys, inlined custom authentication
// strength, beta-only fields).
const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";
const U3 = "00000000-0000-4000-8000-000000000003";
const U4 = "00000000-0000-4000-8000-000000000004";

/** A beta export with the same shape the Entra portal produces. */
function betaExport(overrides: Record<string, unknown> = {}) {
  return {
    "@odata.context":
      "https://graph.microsoft.com/beta/$metadata#identity/conditionalAccess/policies/$entity",
    id: "00000000-0000-4000-9000-0000000000a1",
    templateId: null,
    displayName: "CA101-ADM-AllApps-AnyOS-AnyCli-AnyLoc-ReqPhishResistantMFA",
    createdDateTime: "2026-01-01T00:00:00.0000000Z",
    modifiedDateTime: "2026-01-02T00:00:00.0000000Z",
    state: "enabled",
    deletedDateTime: null,
    // Beta-only fields — v1.0 never returns these.
    partialEnablementStrategy: null,
    sessionControls: null,
    conditions: {
      userRiskLevels: [],
      signInRiskLevels: [],
      clientAppTypes: ["all"],
      platforms: null,
      agents: null,
      // Deprecated and not compared (see COMPARED_FIELDS).
      deviceStates: null,
      applications: {
        includeApplications: ["All"],
        excludeApplications: [],
        includeUserActions: [],
      },
      users: {
        includeUsers: [],
        excludeUsers: [U1, U2, U3, U4],
        includeGroups: ["00000000-0000-4000-9000-0000000000b1"],
        excludeGroups: [],
      },
      locations: { includeLocations: ["All"], excludeLocations: [] },
    },
    grantControls: {
      operator: "OR",
      builtInControls: [],
      customAuthenticationFactors: [],
      termsOfUse: [],
      "authenticationStrength@odata.context":
        "https://graph.microsoft.com/beta/$metadata#...",
      authenticationStrength: {
        id: "00000000-0000-4000-9000-0000000000c1",
        createdDateTime: "2026-01-01T00:00:00.0000000Z",
        modifiedDateTime: "2026-01-01T00:00:00.0000000Z",
        displayName: "custom-admin-strength",
        policyType: "custom",
        requirementsSatisfied: "mfa",
        allowedCombinations: ["fido2", "x509CertificateMultiFactor"],
        combinationConfigurations: [
          {
            "@odata.type": "#microsoft.graph.fido2CombinationConfiguration",
            id: "00000000-0000-4000-9000-0000000000d1",
            appliesToCombinations: ["fido2"],
            allowedAAGUIDs: ["00000000-0000-4000-9000-0000000000e1"],
          },
        ],
      },
    },
    ...overrides,
  };
}

/** Deep clone, so a test can mutate a fixture without affecting others. */
function clone(value: object): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/** Step into a nested object of an untyped fixture. */
function at(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  return obj[key] as Record<string, unknown>;
}

describe("normalizeCaPolicy — metadata and ordering", () => {
  it("strips volatile metadata at the top level", () => {
    const out = normalizeCaPolicy(betaExport());
    for (const key of [
      "id",
      "templateId",
      "createdDateTime",
      "modifiedDateTime",
      "deletedDateTime",
      "@odata.context",
    ]) {
      expect(out, `${key} should be gone`).not.toHaveProperty(key);
    }
  });

  it("drops uncompared fields at the top level AND one level down", () => {
    // Left in, these report permanent drift no admin can fix: a v1.0
    // read never sends them, so they would differ forever. `agents`
    // nests inside `conditions`, which is why a top-level-only
    // allowlist is not enough.
    const out = normalizeCaPolicy(
      betaExport({
        sessionControls: { blockSensitiveActions: null, persistentBrowser: null },
      }),
    );
    expect(out).not.toHaveProperty("partialEnablementStrategy");
    expect(out.conditions).not.toHaveProperty("agents");
    expect(out.sessionControls).not.toHaveProperty("blockSensitiveActions");
    // …while the compared sibling at the same depth survives.
    expect(out.sessionControls).toHaveProperty("persistentBrowser");
  });

  it("keeps every compared condition that the export carries", () => {
    const out = normalizeCaPolicy(betaExport());
    const conditions = out.conditions as Record<string, unknown>;
    for (const key of [
      "users",
      "applications",
      "locations",
      "platforms",
      "clientAppTypes",
      "userRiskLevels",
      "signInRiskLevels",
    ]) {
      expect(conditions, `${key} must be compared`).toHaveProperty(key);
    }
  });

  it("sorts string arrays so Graph's ordering cannot fake drift", () => {
    // Graph does not guarantee order: the same four ids, reordered.
    const a = normalizeCaPolicy(betaExport());
    const reordered = clone(betaExport());
    at(at(reordered, "conditions"), "users").excludeUsers = [U2, U3, U4, U1];
    expect(normalizeCaPolicy(reordered)).toEqual(a);
  });

  it("keeps empty arrays and nulls rather than pruning them", () => {
    // Keeping them is what lets the existing desired-driven diff catch
    // "snapshot had [], tenant now has [x]" without a bespoke differ.
    const out = normalizeCaPolicy(betaExport());
    const conditions = out.conditions as Record<string, unknown>;
    const users = conditions.users as Record<string, unknown>;
    expect(users.excludeGroups).toEqual([]);
    expect(conditions.platforms).toBeNull();
    expect(out.sessionControls).toBeNull();
  });
});

describe("normalizeCaPolicy — authentication strength", () => {
  it("keeps allowedCombinations", () => {
    // The finding this protects: a custom strength's GUID is stable, so
    // reducing it to {id} would let somebody widen it to allow
    // passwords with the diff reporting no change at all.
    const grant = normalizeCaPolicy(betaExport()).grantControls as Record<
      string,
      unknown
    >;
    const strength = grant.authenticationStrength as Record<string, unknown>;
    expect(strength.allowedCombinations).toEqual([
      "fido2",
      "x509CertificateMultiFactor",
    ]);
  });

  it("detects a widened custom strength as drift", () => {
    const before = normalizeCaPolicy(betaExport());
    const widened = clone(betaExport());
    at(at(widened, "grantControls"), "authenticationStrength")
      .allowedCombinations = ["fido2", "password"];
    expect(normalizeCaPolicy(widened)).not.toEqual(before);
  });

  it("strips the strength's own timestamps and its suffixed odata context", () => {
    const grant = normalizeCaPolicy(betaExport()).grantControls as Record<
      string,
      unknown
    >;
    expect(grant).not.toHaveProperty("authenticationStrength@odata.context");
    const strength = grant.authenticationStrength as Record<string, unknown>;
    expect(strength).not.toHaveProperty("createdDateTime");
    expect(strength).not.toHaveProperty("modifiedDateTime");
    expect(strength).not.toHaveProperty("id");
  });

  it("keeps @odata.type — it discriminates a polymorphic type", () => {
    const grant = normalizeCaPolicy(betaExport()).grantControls as Record<
      string,
      unknown
    >;
    const strength = grant.authenticationStrength as Record<string, unknown>;
    const combos = strength.combinationConfigurations as Record<
      string,
      unknown
    >[];
    expect(combos[0]["@odata.type"]).toBe(
      "#microsoft.graph.fido2CombinationConfiguration",
    );
    // …but the object's own id is still metadata.
    expect(combos[0]).not.toHaveProperty("id");
  });
});

describe("parseCaSnapshotUpload — the shapes admins actually have", () => {
  it("accepts a single exported policy object", () => {
    const result = parseCaSnapshotUpload(JSON.stringify(betaExport()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.snapshot.policies).toHaveLength(1);
    expect(result.result.snapshot.policies[0].displayName).toContain("CA101");
  });

  it("accepts an array of policies", () => {
    const two = [betaExport(), betaExport({ id: "other-id" })];
    const result = parseCaSnapshotUpload(JSON.stringify(two));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.snapshot.policies).toHaveLength(2);
  });

  it("accepts a raw collection response with a value array", () => {
    const result = parseCaSnapshotUpload(
      JSON.stringify({ value: [betaExport()] }),
    );
    expect(result.ok).toBe(true);
  });

  it("deduplicates the same policy exported twice", () => {
    // A portal export can contain the same policy twice — the browser
    // suffixes the second download "(1)".
    const result = parseCaSnapshotUpload(
      JSON.stringify([betaExport(), betaExport()]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.snapshot.policies).toHaveLength(1);
    expect(result.result.duplicateCount).toBe(1);
  });

  it("reports which fields it does not compare, including nested ones", () => {
    // The admin has to be told what is outside the comparison rather
    // than assuming the snapshot covers the whole policy.
    const result = parseCaSnapshotUpload(JSON.stringify(betaExport()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.droppedFields).toContain("partialEnablementStrategy");
    expect(result.result.droppedFields).toContain("createdDateTime");
    expect(result.result.droppedFields).toContain("conditions.agents");
    expect(result.result.droppedFields).toContain("conditions.deviceStates");
  });

  it("stores the policy id for matching against live state", () => {
    const result = parseCaSnapshotUpload(JSON.stringify(betaExport()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.snapshot.policies[0].id).toBe(
      "00000000-0000-4000-9000-0000000000a1",
    );
  });
});

describe("parseCaSnapshotUpload — failures speak plain language", () => {
  it("rejects malformed JSON", () => {
    const result = parseCaSnapshotUpload("{not json");
    expect(result).toEqual({ ok: false, error: "This file is not valid JSON." });
  });

  it("rejects a file that is not policies at all", () => {
    const result = parseCaSnapshotUpload(JSON.stringify("hello"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("does not contain Conditional Access");
  });

  it("rejects an empty array", () => {
    const result = parseCaSnapshotUpload("[]");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("no policies");
  });

  it("rejects an entry that is missing id or displayName", () => {
    const result = parseCaSnapshotUpload(
      JSON.stringify([betaExport(), { displayName: "no id here" }]),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("id and a displayName");
  });
});

describe("diffCaSnapshot — the four ways live state can differ", () => {
  /** A live policy, in the shape Graph returns it. */
  function live(id: string, displayName: string, state = "enabled") {
    return { id, displayName, state, conditions: {}, grantControls: null };
  }

  /** The same policy as it was approved into the snapshot. */
  function snap(id: string, displayName: string, state = "enabled"): SnapshotEntry {
    return {
      id,
      displayName,
      policy: normalizeCaPolicy({ id, displayName, state, conditions: {}, grantControls: null }),
    };
  }

  const normalize = (p: unknown) => normalizeCaPolicy(p as Record<string, unknown>);

  it("reports nothing when live state matches the snapshot", () => {
    const findings = diffCaSnapshot(
      [snap("a", "CA001"), snap("b", "CA002")],
      [live("a", "CA001"), live("b", "CA002")],
      normalize,
    );
    expect(findings).toEqual([]);
  });

  it("reports nothing when only array ordering differs", () => {
    const body = (users: string[]) => ({
      id: "a",
      displayName: "CA001",
      state: "enabled",
      conditions: { users: { excludeUsers: users } },
    });
    const entry: SnapshotEntry = {
      id: "a",
      displayName: "CA001",
      policy: normalizeCaPolicy(body(["u1", "u2", "u3"])),
    };
    const findings = diffCaSnapshot([entry], [body(["u3", "u1", "u2"])], normalize);
    expect(findings).toEqual([]);
  });

  it("reports a changed policy with the exact paths that differ", () => {
    const findings = diffCaSnapshot(
      [snap("a", "CA001", "enabled")],
      [live("a", "CA001", "disabled")],
      normalize,
    );
    expect(findings).toEqual([
      { kind: "changed", displayName: "CA001", changedPaths: ["state"] },
    ]);
  });

  it("reports a rename as a rename, not a deletion plus an addition", () => {
    // The naming check exists to make admins rename policies, so a
    // rename must not orphan its snapshot entry.
    const findings = diffCaSnapshot(
      [snap("a", "CA001-old")],
      [live("a", "CA001-new")],
      normalize,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("renamed");
    expect(findings[0].previousDisplayName).toBe("CA001-old");
    expect(findings[0].displayName).toBe("CA001-new");
  });

  it("reports a policy the tenant no longer has as missing", () => {
    const findings = diffCaSnapshot([snap("a", "CA001")], [], normalize);
    expect(findings).toEqual([
      { kind: "missing", displayName: "CA001", changedPaths: [] },
    ]);
  });

  it("reports a policy the snapshot does not know as unmanaged", () => {
    // The most security-relevant class: somebody added a policy outside
    // the approved set, which is how a bypass gets in.
    const findings = diffCaSnapshot([], [live("z", "CA999-rogue")], normalize);
    expect(findings).toEqual([
      { kind: "unmanaged", displayName: "CA999-rogue", changedPaths: [] },
    ]);
  });

  it("matches a deleted-and-recreated policy by name instead of reporting two findings", () => {
    // Rebuilding a policy in the portal gives it a new id. By id alone
    // that reads as one deletion plus one unrelated new policy.
    const findings = diffCaSnapshot(
      [snap("old-id", "CA001")],
      [live("new-id", "CA001", "disabled")],
      normalize,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "changed", displayName: "CA001" });
  });

  it("reports nothing for a recreated policy whose body is unchanged", () => {
    const findings = diffCaSnapshot(
      [snap("old-id", "CA001")],
      [live("new-id", "CA001")],
      normalize,
    );
    expect(findings).toEqual([]);
  });

  it("separates a real deletion from a real addition", () => {
    const findings = diffCaSnapshot(
      [snap("a", "CA001")],
      [live("z", "CA999")],
      normalize,
    );
    expect(findings.map((f) => [f.kind, f.displayName])).toEqual([
      ["missing", "CA001"],
      ["unmanaged", "CA999"],
    ]);
  });
});

describe("diffCaSnapshot — regressions", () => {
  function live(id: string, displayName: string, state = "enabled") {
    return { id, displayName, state, conditions: {}, grantControls: null };
  }
  function snap(id: string, displayName: string): SnapshotEntry {
    return {
      id,
      displayName,
      policy: normalizeCaPolicy({ id, displayName, state: "enabled", conditions: {} }),
    };
  }
  const normalize = (p: unknown) => normalizeCaPolicy(p as Record<string, unknown>);

  it("does not swallow a deletion when two snapshot entries share a name", () => {
    // Entra permits duplicate display names. Matching pass 2 by name
    // without consuming the match bound both entries to one live
    // policy, so the second deletion vanished.
    const findings = diffCaSnapshot(
      [snap("old-a", "CA001"), snap("old-b", "CA001")],
      [live("new-a", "CA001")],
      normalize,
    );
    expect(findings.filter((f) => f.kind === "missing")).toHaveLength(1);
  });

  it("treats a field absent on one side and null on the other as equal", () => {
    // The snapshot comes from a beta export, the live read from v1.0.
    // "not set" and "not returned by this version" are the same fact,
    // and reporting them as drift is unfixable for the admin.
    const entry: SnapshotEntry = {
      id: "a",
      displayName: "CA001",
      policy: normalizeCaPolicy({
        id: "a",
        displayName: "CA001",
        state: "enabled",
        conditions: {},
        sessionControls: null,
      }),
    };
    const findings = diffCaSnapshot(
      [entry],
      [live("a", "CA001")],
      normalize,
    );
    expect(findings).toEqual([]);
  });
});
