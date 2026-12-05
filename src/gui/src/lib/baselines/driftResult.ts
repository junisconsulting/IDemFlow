/**
 * The drift report's stored result (spec drift-signal, decisions 1-4a):
 * which checks drift, how badly and since when, plus the checks a run could
 * not read. Written by every run that checked the tenant, whether or not its
 * mail went out, so the start page and the Drift Overview show what the last
 * scheduled check found.
 *
 * Catalog names, severities and counts only — never a setting value or a
 * finding, the summary-only rule of the drift mail.
 */

import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { resourceKey } from "@/lib/baselines/resourceKey";
import type { DriftReport } from "@/lib/baselines/driftReport";
import type { DriftCheckResult, DriftResult } from "@/types/automation";

/**
 * Build this run's result from its report and the previous result.
 *
 * "Since" is the first run in which a check drifted: carried while the check
 * keeps drifting or cannot be read, set to `checkedAt` when it starts
 * drifting, and gone once a run reads it clean. A check that could not be
 * read keeps its previous entry, marked unreadable — unknown is never "no
 * drift". A licence-gated check is left out (it can never be read here), and
 * a missing resource is no drift, as in the mail.
 */
export function buildDriftResult(
  report: DriftReport,
  previous: DriftResult | null,
  checkedAt: string,
): DriftResult {
  const before = new Map((previous?.checks ?? []).map((c) => [`${c.categoryId}|${c.resourceKey}`, c]));
  const checks: DriftCheckResult[] = [];

  for (const category of report.categories) {
    const { categoryId, categoryName } = category;
    /** The previous entry marked unreadable, or a placeholder that says nothing is known */
    const unreadable = (key: string, name: string): DriftCheckResult => {
      const prior = before.get(`${categoryId}|${key}`);
      return prior
        ? { ...prior, categoryName, name, unreadable: true }
        : { categoryId, categoryName, resourceKey: key, name, severity: null, findings: 0, since: null, unreadable: true };
    };

    // A category that failed as a whole has no resource results: every check
    // of its active posture is unreadable. resolveActivePostures only ever
    // hands out catalog postures, so the lookup finds one.
    if (category.status === "error" && category.resources.length === 0) {
      const posture = CATEGORY_BY_ID[categoryId]?.postures.find((p) => p.id === category.postureId);
      for (const resource of posture?.resources ?? []) {
        checks.push(unreadable(resourceKey(resource), resource.displayName));
      }
      continue;
    }

    for (const r of category.resources) {
      if (r.status === "drifts") {
        const prior = before.get(`${categoryId}|${r.resourceKey}`);
        checks.push({
          categoryId,
          categoryName,
          resourceKey: r.resourceKey,
          name: r.name,
          severity: r.severity,
          findings: r.driftCount,
          // An unreadable entry never seen drifting has no since: it starts now.
          since: prior?.since ?? checkedAt,
        });
      } else if (r.status === "error" && !r.licenseRequired) {
        checks.push(unreadable(r.resourceKey, r.name));
      }
    }
  }

  return { checkedAt, checks };
}
