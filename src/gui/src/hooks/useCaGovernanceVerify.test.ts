/**
 * Tests for the Conditional Access audit page's banner severity
 * (caGovernanceSeverity in src/hooks/useCaGovernanceVerify.ts).
 *
 * The banner follows the worst finding: a break-glass gap can lock every
 * admin out, so a check that failed beside it (throttled, refused) must
 * never tone it down to a warning.
 */

import { describe, expect, it } from "vitest";
import { caGovernanceSeverity } from "@/hooks/useCaGovernanceVerify";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import type { BaselineResourceVerifyResult, BaselineVerifyResult } from "@/types/baselines";

const CA = CATEGORY_BY_ID["conditional-access"];
const POSTURE = CA.postures[0];

type Status = BaselineResourceVerifyResult["status"];

/** One CA check of the real catalog, by its resource type, ended in `status` */
function check(resourceType: string, status: Status): BaselineResourceVerifyResult {
  return {
    resource: POSTURE.resources.find((r) => r.resourceType === resourceType)!,
    status,
    driftedProperties: [],
    errorMessage: status === "error" ? "Too many requests." : undefined,
  };
}

const breakGlass = (status: Status) => check("microsoft.entra.caBreakGlass", status);
const snapshot = (status: Status) => check("microsoft.entra.caSnapshot", status);

/** The severity of a verify run with these checks, counted the way the hook counts them */
function severityOf(...resources: BaselineResourceVerifyResult[]) {
  const count = (status: Status) => resources.filter((r) => r.status === status).length;
  const result: BaselineVerifyResult = {
    posture: POSTURE,
    category: CA,
    resources,
    totalDriftedProperties: 0,
    errorCount: count("error"),
    verifiedAt: "2026-12-02T03:00:00.000Z",
  };
  return caGovernanceSeverity(result, {
    matches: count("matches"),
    drift: count("drifts"),
    missing: count("missing"),
    errors: count("error"),
  }, null);
}

describe("caGovernanceSeverity", () => {
  it("is info before the first verify answered", () => {
    expect(caGovernanceSeverity(null, { matches: 0, drift: 0, missing: 0, errors: 0 }, null)).toBe("info");
  });

  it("is a warning, not 'not configured', when the whole verify failed", () => {
    const none = { matches: 0, drift: 0, missing: 0, errors: 0 };
    expect(caGovernanceSeverity(null, none, "Too many requests.")).toBe("warning");
  });

  it("is a warning when a re-run failed behind an earlier clean result", () => {
    const resources = [breakGlass("matches"), snapshot("matches")];
    const earlier: BaselineVerifyResult = {
      posture: POSTURE,
      category: CA,
      resources,
      totalDriftedProperties: 0,
      errorCount: 0,
      verifiedAt: "2026-12-02T03:00:00.000Z",
    };
    const counts = { matches: 2, drift: 0, missing: 0, errors: 0 };
    expect(caGovernanceSeverity(earlier, counts, "Too many requests.")).toBe("warning");
  });

  it("stays critical on a break-glass gap although another check failed", () => {
    expect(severityOf(breakGlass("drifts"), snapshot("error"))).toBe("critical");
  });

  it("is critical on a break-glass gap alone", () => {
    expect(severityOf(breakGlass("drifts"), snapshot("matches"))).toBe("critical");
  });

  it("is a warning when a check failed and nothing drifted", () => {
    expect(severityOf(breakGlass("error"), snapshot("matches"))).toBe("warning");
  });

  it("is a warning when only another check drifted", () => {
    expect(severityOf(breakGlass("matches"), snapshot("drifts"))).toBe("warning");
  });

  it("is info when a check is not configured and nothing drifted", () => {
    expect(severityOf(breakGlass("missing"), snapshot("matches"))).toBe("info");
  });

  it("is ok when every check matches", () => {
    expect(severityOf(breakGlass("matches"), snapshot("matches"))).toBe("ok");
  });
});
