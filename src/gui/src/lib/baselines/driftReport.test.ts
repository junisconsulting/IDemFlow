/**
 * Tests for the drift report's change detection
 * (src/lib/baselines/driftReport.ts).
 *
 * The scheduled automation mails exactly when `changed` is true, so these
 * pin the cases that decide whether an admin gets a mail: first run,
 * unchanged, new and resolved drift, a failed check (which must never
 * read as "resolved"), a posture switch — and that nothing tenant-specific
 * ends up in the report or the persisted state.
 */

import { describe, it, expect } from "vitest";
import { buildDriftReport, type DriftState } from "@/lib/baselines/driftReport";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import type { UnifiedCategoryDriftEntry } from "@/lib/baselines/verifyAllCategories";
import type { BaselineResourceVerifyResult } from "@/types/baselines";

const TENANT = "00000000-0000-4000-8000-00000000aaaa";
const AUTHZ = CATEGORY_BY_ID["tenant-authz"];
const CA = CATEGORY_BY_ID["conditional-access"];

const APPS = "defaultUserRolePermissions.allowedToCreateApps";
const MSOL = "blockMsolPowerShell";

/** A tenant-authz entry whose single resource ended in `status` */
function authz(
  status: BaselineResourceVerifyResult["status"],
  drifted: string[] = [],
  postureId = "hardened",
): UnifiedCategoryDriftEntry {
  const posture = AUTHZ.postures.find((p) => p.id === postureId)!;
  return {
    categoryId: AUTHZ.id,
    postureId,
    result: {
      posture,
      category: AUTHZ,
      resources: [
        {
          resource: posture.resources[0],
          status,
          driftedProperties: drifted.map((propertyName) => ({
            propertyName,
            currentValue: true,
            desiredValue: false,
          })),
          errorMessage: status === "error" ? "Too many requests." : undefined,
        },
      ],
      totalDriftedProperties: drifted.length,
      errorCount: status === "error" ? 1 : 0,
      verifiedAt: "2026-09-24T03:00:00.000Z",
    },
  };
}

/** The tenant-authz category failing as a whole */
function authzFailed(): UnifiedCategoryDriftEntry {
  return {
    categoryId: AUTHZ.id,
    postureId: "hardened",
    result: null,
    errorMessage: "You don't have permission for this action.",
  };
}

/** Run the report and hand back the state the next run would get */
async function run(entry: UnifiedCategoryDriftEntry, previousState: DriftState | null) {
  return buildDriftReport([entry], { tenantId: TENANT, previousState });
}

describe("buildDriftReport — when the drift picture changes", () => {
  it("treats the first run as a change and reports current drift as new", async () => {
    const report = await run(authz("drifts", [APPS, MSOL]), null);

    expect(report.initial).toBe(true);
    expect(report.changed).toBe(true);
    expect(report.totals).toMatchObject({ drifts: 2, newFindings: 2, errors: 0 });
    expect(report.categories[0]).toMatchObject({
      status: "drift",
      // App creation is critical — the dotted path reaches its rule.
      worstSeverity: "critical",
    });
  });

  it("reports no change when the same drift is found again", async () => {
    const first = await run(authz("drifts", [APPS]), null);
    const second = await run(authz("drifts", [APPS]), first.nextState);

    expect(second.initial).toBe(false);
    expect(second.changed).toBe(false);
  });

  it("reports a new drift next to an unchanged one", async () => {
    const first = await run(authz("drifts", [APPS]), null);
    const second = await run(authz("drifts", [APPS, MSOL]), first.nextState);

    expect(second.changed).toBe(true);
    expect(second.totals.newFindings).toBe(1);
    expect(second.totals.resolvedFindings).toBe(0);
  });

  it("reports resolved drift once nothing is left", async () => {
    const first = await run(authz("drifts", [APPS]), null);
    const second = await run(authz("matches"), first.nextState);

    expect(second.changed).toBe(true);
    expect(second.totals.resolvedFindings).toBe(1);
    expect(second.totals.drifts).toBe(0);
  });

  it("reports a finding whose live value changed while it stays drifted", async () => {
    // E.g. a snapshot finding going from "changed" to "missing" when the
    // policy is deleted — same property name, different live value.
    const first = await run(authz("drifts", [APPS]), null);
    const worse = authz("drifts", [APPS]);
    worse.result!.resources[0].driftedProperties[0].currentValue = "something else";
    const second = await run(worse, first.nextState);

    expect(second.changed).toBe(true);
    expect(second.totals).toMatchObject({ newFindings: 1, resolvedFindings: 1 });
  });

  it("treats a posture switch as a change", async () => {
    const first = await run(authz("matches"), null);
    const second = await run(authz("matches", [], "balanced"), first.nextState);

    expect(second.changed).toBe(true);
    expect(second.categories[0].postureChanged).toBe(true);
  });

  it("starts over when the previous state belongs to another tenant", async () => {
    const other = await buildDriftReport([authz("drifts", [APPS])], {
      tenantId: "00000000-0000-4000-8000-00000000bbbb",
      previousState: null,
    });
    const report = await run(authz("drifts", [APPS]), other.nextState);

    expect(report.initial).toBe(true);
  });
});

describe("buildDriftReport — a failed check never reads as resolved", () => {
  it("carries a resource's findings forward while its check errors", async () => {
    const first = await run(authz("drifts", [APPS, MSOL]), null);
    const failed = await run(authz("error"), first.nextState);

    // The failure itself is news, but nothing was fixed.
    expect(failed.changed).toBe(true);
    expect(failed.totals.errors).toBe(1);
    expect(failed.totals.resolvedFindings).toBe(0);
    expect(failed.nextState).toEqual({
      ...first.nextState,
      categories: {
        [AUTHZ.id]: {
          ...first.nextState.categories[AUTHZ.id],
          resources: Object.fromEntries(
            Object.entries(first.nextState.categories[AUTHZ.id].resources).map(
              ([key, r]) => [key, { ...r, status: "error" }],
            ),
          ),
        },
      },
    });

    // Recovering with the same drift: a status change, but no "new" drift.
    const recovered = await run(authz("drifts", [APPS, MSOL]), failed.nextState);
    expect(recovered.changed).toBe(true);
    expect(recovered.totals.newFindings).toBe(0);
    expect(recovered.totals.resolvedFindings).toBe(0);
  });

  it("mails a whole-category failure once, not on every run", async () => {
    const first = await run(authz("drifts", [APPS]), null);
    const failed = await run(authzFailed(), first.nextState);
    const stillFailed = await run(authzFailed(), failed.nextState);
    const recovered = await run(authz("drifts", [APPS]), stillFailed.nextState);

    expect(failed.changed).toBe(true);
    expect(failed.totals.errors).toBe(1);
    expect(failed.nextState.categories[AUTHZ.id].resources).toEqual(
      first.nextState.categories[AUTHZ.id].resources,
    );
    expect(stillFailed.changed).toBe(false);
    expect(recovered.changed).toBe(true);
    expect(recovered.totals.newFindings).toBe(0);
  });

  it("reports a resource that went missing through its status, not as fixed", async () => {
    const first = await run(authz("drifts", [APPS]), null);
    const missing = await run(authz("missing"), first.nextState);

    expect(missing.changed).toBe(true);
    expect(missing.totals.resolvedFindings).toBe(0);
    expect(missing.categories[0].resources[0].statusChanged).toBe(true);
  });
});

describe("buildDriftReport — nothing tenant-specific leaves the module", () => {
  it("keeps policy names and live values out of the report and the state", async () => {
    const posture = CA.postures[0];
    const breakGlass = posture.resources.find(
      (r) => r.aggregateCheck?.type === "ca-governance" && r.aggregateCheck.check === "break-glass",
    )!;
    const entry: UnifiedCategoryDriftEntry = {
      categoryId: CA.id,
      postureId: posture.id,
      result: {
        posture,
        category: CA,
        resources: [
          {
            resource: breakGlass,
            status: "drifts",
            driftedProperties: [
              {
                propertyName: "SENTINEL-CA-POLICY-NAME",
                currentValue: "SENTINEL-LIVE-VALUE",
                desiredValue: "SENTINEL-DESIRED-VALUE",
              },
            ],
            // The live policy list verify keeps for the config export.
            actual: [{ id: "SENTINEL-POLICY-ID", displayName: "SENTINEL-CA-POLICY-NAME" }],
          },
        ],
        totalDriftedProperties: 1,
        errorCount: 0,
        verifiedAt: "2026-09-24T03:00:00.000Z",
      },
    };

    const report = await buildDriftReport([entry], { tenantId: TENANT, previousState: null });

    expect(JSON.stringify(report)).not.toContain("SENTINEL");
    expect(report.categories[0].worstSeverity).toBe("critical");
  });
});

describe("buildDriftReport — a resource the licence makes unavailable", () => {
  /** The tenant-authz entry, its resource not available for want of P1 */
  function unavailable(): UnifiedCategoryDriftEntry {
    const entry = authz("error");
    const r = entry.result!.resources[0];
    entry.result!.resources[0] = { ...r, errorMessage: "Needs Microsoft Entra ID P1 or P2.", licenseRequired: "P1" };
    entry.result!.errorCount = 0;
    return entry;
  }

  it("is neither a drift nor an error, and drops the earlier drift once", async () => {
    const first = await run(authz("drifts", [APPS]), null);
    const gone = await run(unavailable(), first.nextState);
    const again = await run(unavailable(), gone.nextState);

    expect(gone.changed).toBe(true);
    expect(gone.totals.errors).toBe(0);
    expect(gone.totals.drifts).toBe(0);
    expect(gone.categories[0].status).toBe("ok");
    expect(again.changed).toBe(false);
  });
});
