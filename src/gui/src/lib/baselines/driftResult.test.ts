/**
 * The drift report's stored result (spec drift-signal, decisions 2-4a):
 * "drifted since" set, carried and restarted across runs; unreadable checks
 * keep their entry; licence-gated checks and missing resources are no drift.
 */
import { describe, expect, it } from "vitest";
import { buildDriftResult } from "@/lib/baselines/driftResult";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { resourceKey } from "@/lib/baselines/resourceKey";
import type { DriftReport, DriftReportCategory, DriftReportResource } from "@/lib/baselines/driftReport";
import type { DriftResult } from "@/types/automation";

const T1 = "2026-11-29T10:00:00.000Z";
const T2 = "2026-11-29T10:15:00.000Z";
const T3 = "2026-11-29T10:30:00.000Z";

/** One resource of a report; only what the result reads matters */
function resource(key: string, status: DriftReportResource["status"], extra: Partial<DriftReportResource> = {}): DriftReportResource {
  return {
    resourceKey: key,
    name: `Check ${key}`,
    status,
    severity: status === "drifts" ? "high" : null,
    driftCount: status === "drifts" ? 2 : 0,
    newCount: 0,
    resolvedCount: 0,
    statusChanged: false,
    ...extra,
  };
}

/** One category of a report */
function category(resources: DriftReportResource[], extra: Partial<DriftReportCategory> = {}): DriftReportCategory {
  return {
    categoryId: "auth-methods",
    categoryName: "Authentication Methods",
    postureId: "phishing-resistant",
    postureName: "Phishing-resistant",
    postureChanged: false,
    status: "ok",
    worstSeverity: null,
    driftCount: 0,
    newCount: 0,
    resolvedCount: 0,
    errorCount: 0,
    resources,
    ...extra,
  };
}

/** A report of these categories */
function report(categories: DriftReportCategory[]): DriftReport {
  return {
    tenantId: "t",
    initial: false,
    changed: true,
    totals: { drifts: 0, errors: 0, newFindings: 0, resolvedFindings: 0 },
    categories,
    nextState: { version: 1, tenantId: "t", categories: {} },
  };
}

describe("buildDriftResult", () => {
  it("lists a drifting check with severity, findings and since = this run", () => {
    const result = buildDriftResult(report([category([resource("sms", "drifts"), resource("fido2", "matches")])]), null, T1);
    expect(result).toEqual({
      checkedAt: T1,
      checks: [
        {
          categoryId: "auth-methods",
          categoryName: "Authentication Methods",
          resourceKey: "sms",
          name: "Check sms",
          severity: "high",
          findings: 2,
          since: T1,
        },
      ],
    });
  });

  it("carries since while the check keeps drifting, also when the next run is the other mode", () => {
    const first = buildDriftResult(report([category([resource("sms", "drifts")])]), null, T1);
    const second = buildDriftResult(
      report([category([resource("sms", "drifts", { severity: "critical", driftCount: 3 })])]),
      first,
      T2,
    );
    expect(second.checks[0]).toMatchObject({ since: T1, severity: "critical", findings: 3 });
    expect(second.checkedAt).toBe(T2);
  });

  it("drops a check once a run reads it clean, and restarts since on the next drift", () => {
    const first = buildDriftResult(report([category([resource("sms", "drifts")])]), null, T1);
    const clean = buildDriftResult(report([category([resource("sms", "matches")])]), first, T2);
    expect(clean.checks).toEqual([]);
    const again = buildDriftResult(report([category([resource("sms", "drifts")])]), clean, T3);
    expect(again.checks[0].since).toBe(T3);
  });

  it("keeps an unreadable check's entry and since, marked unreadable, and carries since past it", () => {
    const first = buildDriftResult(report([category([resource("sms", "drifts")])]), null, T1);
    const failed = buildDriftResult(report([category([resource("sms", "error")], { status: "error" })]), first, T2);
    expect(failed.checks).toEqual([{ ...first.checks[0], unreadable: true }]);
    const back = buildDriftResult(report([category([resource("sms", "drifts")])]), failed, T3);
    expect(back.checks).toEqual([{ ...first.checks[0] }]);
  });

  it("lists an unreadable check never seen drifting with findings 0, no since and no severity", () => {
    const result = buildDriftResult(report([category([resource("sms", "error")], { status: "error" })]), null, T1);
    expect(result.checks).toEqual([
      {
        categoryId: "auth-methods",
        categoryName: "Authentication Methods",
        resourceKey: "sms",
        name: "Check sms",
        severity: null,
        findings: 0,
        since: null,
        unreadable: true,
      },
    ]);
    // It starts drifting now, not when it first failed.
    const drifting = buildDriftResult(report([category([resource("sms", "drifts")])]), result, T2);
    expect(drifting.checks[0].since).toBe(T2);
  });

  it("marks every check of a category that failed as a whole unreadable, keeping earlier entries", () => {
    const posture = CATEGORY_BY_ID["auth-methods"].postures.find((p) => p.id === "phishing-resistant")!;
    const keys = posture.resources.map(resourceKey);
    const first = buildDriftResult(report([category([resource(keys[0], "drifts")])]), null, T1);
    const failed = buildDriftResult(
      report([category([], { status: "error", errorMessage: "Verify threw", errorCount: 1 })]),
      first,
      T2,
    );
    expect(failed.checks.map((c) => c.resourceKey)).toEqual(keys);
    expect(failed.checks.every((c) => c.unreadable)).toBe(true);
    expect(failed.checks[0]).toMatchObject({ since: T1, findings: 2, severity: "high" });
    expect(failed.checks[1]).toMatchObject({ name: posture.resources[1].displayName, since: null, findings: 0 });
  });

  it("leaves out a licence-gated check, even one that drifted before", () => {
    const first = buildDriftResult(report([category([resource("pim", "drifts")])]), null, T1);
    const gated = buildDriftResult(
      report([category([resource("pim", "error", { licenseRequired: "P2" })], { status: "error" })]),
      first,
      T2,
    );
    expect(gated.checks).toEqual([]);
  });

  it("treats a missing resource as no drift", () => {
    const previous: DriftResult = buildDriftResult(report([category([resource("sms", "drifts")])]), null, T1);
    expect(buildDriftResult(report([category([resource("sms", "missing")])]), previous, T2).checks).toEqual([]);
  });

  it("carries no setting values: only catalog names, counts and dates", () => {
    const result = buildDriftResult(report([category([resource("sms", "drifts")])]), null, T1);
    expect(Object.keys(result.checks[0]).sort()).toEqual(
      ["categoryId", "categoryName", "findings", "name", "resourceKey", "severity", "since"].sort(),
    );
  });
});
