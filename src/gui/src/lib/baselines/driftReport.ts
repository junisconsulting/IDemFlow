/**
 * Drift report — the change-detection layer behind the backend's
 * scheduled "Baseline drift report" automation.
 *
 * Takes one full-catalog verify (verifyAllCategories) plus the state the
 * previous run left behind, and answers the only question the automation
 * mails about: did the drift picture CHANGE? Unchanged drift produces no
 * mail, so a daily run does not become a daily mail nobody reads.
 *
 * Three rules shape everything here:
 *
 *   - Nothing tenant-specific leaves this module. The report carries
 *     catalog names, counts and severities; the stored state carries
 *     catalog keys and SHA-256 hashes of the finding keys. Conditional
 *     Access findings are named after live policies, and the automation
 *     store is served without the admin gate, so no finding key is ever
 *     stored in clear.
 *   - A failed check reports nothing as resolved. A resource that errors
 *     keeps the findings of the previous run (carry-forward); otherwise a
 *     throttled or refused read would read as "everything fixed" and send
 *     a false all-clear.
 *   - The first run for a tenant is always a change, so the recipients
 *     get an initial report that proves the pipeline works.
 */

import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { classifyDrift, severityRank } from "@/lib/baselines/driftSeverity";
import { resourceKey } from "@/lib/baselines/resourceKey";
import type { UnifiedCategoryDriftEntry } from "@/lib/baselines/verifyAllCategories";
import type {
  BaselineResourceVerifyResult,
  DriftSeverity,
} from "@/types/baselines";

type ResourceStatus = BaselineResourceVerifyResult["status"];

/** One resource as the next run needs to remember it */
export interface ResourceState {
  status: ResourceStatus;
  /** SHA-256 of `${resourceKey}|${propertyName}|${currentValue}` per finding, sorted */
  findings: string[];
}

/** One category as the next run needs to remember it */
export interface CategoryState {
  postureId: string;
  /** The whole category failed to verify (unknown posture, thrown verify) */
  failed: boolean;
  resources: Record<string, ResourceState>;
}

/** Everything the automation persists between runs — no names, no values */
export interface DriftState {
  version: 1;
  /** The state is only comparable with a run against the same tenant */
  tenantId: string;
  categories: Record<string, CategoryState>;
}

/** One resource in the report — catalog name, counts, severity */
export interface DriftReportResource {
  resourceKey: string;
  name: string;
  status: ResourceStatus;
  /** Worst severity of its drifted properties; null unless status is `drifts` */
  severity: DriftSeverity | null;
  driftCount: number;
  newCount: number;
  resolvedCount: number;
  /** Status differs from the previous run (e.g. drifts → error) */
  statusChanged: boolean;
  /** Mapped reason for `error` / `missing` — never a Graph payload */
  message?: string;
  /** Set on an `error` the tenant's licence causes: never readable here, so no drift signal */
  licenseRequired?: "P1" | "P2";
}

/** One category in the report */
export interface DriftReportCategory {
  categoryId: string;
  categoryName: string;
  /** The active posture's id — names the checks of a category that failed as a whole */
  postureId: string;
  postureName: string;
  /** The active posture differs from the previous run's */
  postureChanged: boolean;
  /** `ok` = no drift and no error (`missing` resources allowed) */
  status: "ok" | "drift" | "error";
  /** Why the whole category failed, when it did */
  errorMessage?: string;
  worstSeverity: DriftSeverity | null;
  driftCount: number;
  newCount: number;
  resolvedCount: number;
  errorCount: number;
  resources: DriftReportResource[];
}

/** The outcome of one scheduled check */
export interface DriftReport {
  tenantId: string;
  /** No previous state exists for this tenant */
  initial: boolean;
  /** The drift picture differs from the previous run — the mail trigger */
  changed: boolean;
  totals: {
    drifts: number;
    errors: number;
    newFindings: number;
    resolvedFindings: number;
  };
  categories: DriftReportCategory[];
  /** What to persist for the next run */
  nextState: DriftState;
}

/** SHA-256 hex digest — Web Crypto exists in Node 22 and every browser */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The finding hashes of one verified resource.
 *
 * The live value is part of the identity, so a finding that changes while
 * it stays drifted is news too: a snapshot finding going from "changed" to
 * "missing" (the policy was deleted), a second break-glass account dropping
 * out of an already-flagged policy, a setting moving to a different wrong
 * value. Such a change reads as one resolved plus one new finding.
 *
 * shortcut: Conditional Access findings are keyed by policy DISPLAY
 * NAME (that is all the CA checks emit), so renaming a policy reads as
 * one resolved plus one new finding. Upgrade path: a stable key (the
 * policy id) on DriftedProperty, set by the CA checks.
 */
async function findingHashes(
  key: string,
  result: BaselineResourceVerifyResult,
): Promise<string[]> {
  const hashes = await Promise.all(
    result.driftedProperties.map((p) =>
      sha256(`${key}|${p.propertyName}|${JSON.stringify(p.currentValue ?? null)}`),
    ),
  );
  return [...new Set(hashes)].sort();
}

/** How many entries of `a` are not in `b` */
function countMissingFrom(a: readonly string[], b: readonly string[]): number {
  const other = new Set(b);
  return a.filter((h) => !other.has(h)).length;
}

/** The higher of two severities (null = none) */
function worse(a: DriftSeverity | null, b: DriftSeverity | null): DriftSeverity | null {
  if (!a) return b;
  if (!b) return a;
  return severityRank(b) > severityRank(a) ? b : a;
}

/**
 * Build the report and the state for the next run.
 *
 * `previousState` from another tenant is ignored — its keys would say
 * nothing about this one.
 */
export async function buildDriftReport(
  entries: readonly UnifiedCategoryDriftEntry[],
  { tenantId, previousState }: { tenantId: string; previousState: DriftState | null },
): Promise<DriftReport> {
  const previous =
    previousState?.version === 1 && previousState.tenantId === tenantId
      ? previousState
      : null;

  const categories: DriftReportCategory[] = [];
  const nextCategories: Record<string, CategoryState> = {};

  for (const entry of entries) {
    // Entries are built from POSTURE_CATALOG, so the category always exists.
    const catalogCategory = CATEGORY_BY_ID[entry.categoryId];
    const before = previous?.categories[entry.categoryId];
    const postureName =
      catalogCategory.postures.find((p) => p.id === entry.postureId)?.displayName ??
      entry.postureId;
    const postureChanged = !!before && before.postureId !== entry.postureId;

    // The whole category failed: nothing is known about its resources,
    // so the previous run's picture is carried forward untouched.
    if (!entry.result) {
      nextCategories[entry.categoryId] = {
        postureId: entry.postureId,
        failed: true,
        resources: before?.resources ?? {},
      };
      categories.push({
        categoryId: entry.categoryId,
        categoryName: catalogCategory.displayName,
        postureId: entry.postureId,
        postureName,
        postureChanged,
        status: "error",
        errorMessage: entry.errorMessage,
        worstSeverity: null,
        driftCount: 0,
        newCount: 0,
        resolvedCount: 0,
        errorCount: 1,
        resources: [],
      });
      continue;
    }

    const resources: DriftReportResource[] = [];
    const nextResources: Record<string, ResourceState> = {};
    for (const result of entry.result.resources) {
      const key = resourceKey(result.resource);
      const prior = before?.resources[key];
      // Carry-forward: a failed check keeps what the last run saw. A licence-unavailable
      // resource has nothing to look at, so its earlier findings go.
      const findings = result.licenseRequired
        ? []
        : result.status === "error"
          ? (prior?.findings ?? [])
          : await findingHashes(key, result);
      nextResources[key] = { status: result.status, findings };

      // Findings only count as resolved where the check actually looked
      // and found the resource: a resource that went missing is reported
      // through its status, not as "fixed".
      const looked = result.status === "matches" || result.status === "drifts";
      resources.push({
        resourceKey: key,
        name: result.resource.displayName,
        status: result.status,
        severity:
          result.status === "drifts"
            ? classifyDrift(result.resource.resourceType, result.driftedProperties).severity
            : null,
        driftCount: result.driftedProperties.length,
        newCount: looked ? countMissingFrom(findings, prior?.findings ?? []) : 0,
        resolvedCount: looked && prior ? countMissingFrom(prior.findings, findings) : 0,
        statusChanged: !!prior && prior.status !== result.status,
        message: result.errorMessage,
        ...(result.licenseRequired ? { licenseRequired: result.licenseRequired } : {}),
      });
    }

    nextCategories[entry.categoryId] = {
      postureId: entry.postureId,
      failed: false,
      resources: nextResources,
    };
    const errorCount = resources.filter((r) => r.status === "error" && !r.licenseRequired).length;
    const driftCount = resources.reduce((sum, r) => sum + r.driftCount, 0);
    categories.push({
      categoryId: entry.categoryId,
      categoryName: catalogCategory.displayName,
      postureId: entry.postureId,
      postureName,
      postureChanged,
      status: errorCount > 0 ? "error" : driftCount > 0 ? "drift" : "ok",
      worstSeverity: resources.reduce<DriftSeverity | null>(
        (acc, r) => worse(acc, r.severity),
        null,
      ),
      driftCount,
      newCount: resources.reduce((sum, r) => sum + r.newCount, 0),
      resolvedCount: resources.reduce((sum, r) => sum + r.resolvedCount, 0),
      errorCount,
      resources,
    });
  }

  const totals = {
    drifts: categories.reduce((sum, c) => sum + c.driftCount, 0),
    errors: categories.reduce((sum, c) => sum + c.errorCount, 0),
    newFindings: categories.reduce((sum, c) => sum + c.newCount, 0),
    resolvedFindings: categories.reduce((sum, c) => sum + c.resolvedCount, 0),
  };

  const changed =
    !previous ||
    categories.some((c) => {
      const before = previous.categories[c.categoryId];
      return (
        !before ||
        c.postureChanged ||
        before.failed !== nextCategories[c.categoryId].failed ||
        c.newCount > 0 ||
        c.resolvedCount > 0 ||
        c.resources.some((r) => r.statusChanged || !before.resources[r.resourceKey])
      );
    });

  return {
    tenantId,
    initial: !previous,
    changed,
    totals,
    categories,
    nextState: { version: 1, tenantId, categories: nextCategories },
  };
}
