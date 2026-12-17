import { useMemo, useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  Building2,
  CircleCheck,
  CircleX,
  Download,
  ExternalLink,
  Loader2,
  Library,
  Radar,
  RefreshCw,
  ShieldAlert,
  CircleAlert,
  CircleHelp,
  Wrench,
  ChevronRight,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { DriftSeverityBadge } from "@/components/baselines/DriftSeverityBadge";
import { DriftDiffViewer } from "@/components/baselines/DriftDiffViewer";
import { ApplyBaselineDialog } from "@/components/baselines/ApplyBaselineDialog";
import { DriftCategorySummaryList } from "@/components/baselines/DriftCategorySummaryList";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { useActiveTenantKey, useTenantContext } from "@/contexts/TenantContext";
import { useUnifiedDriftStatus } from "@/hooks/useUnifiedDriftStatus";
import { useAutomations } from "@/hooks/useAutomations";
import {
  DRIFT_TEMPLATE_ID,
  driftedChecks,
  driftResultStale,
  driftSignal,
  unreadableCategories,
  type DriftSignal,
} from "@/lib/dashboard/jobs";
import { formatDate, formatDateTime } from "@/lib/dateUtils";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useBaselineApply } from "@/hooks/useBaselineApply";
import { useActivePostures } from "@/hooks/useActivePostures";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import { classifyDrift, severityRank } from "@/lib/baselines/driftSeverity";
import { isResourceWritable } from "@/lib/baselines/baselineApply";
import { resourceKey, isAggregateKind } from "@/lib/baselines/resourceKey";
import { countOverrideLeaves } from "@/lib/baselines/postureOverrides";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import { unavailableText } from "@/lib/baselines/verifyPosture";
import {
  postureChoicesHold,
  postureChoicesUnreadable,
  POSTURE_CHOICES_UNREADABLE,
} from "@/lib/baselines/postureChoices";
import {
  buildConfigExport,
  configExportFilename,
  readTenantIdentity,
} from "@/lib/baselines/configExport";
import { downloadFile } from "@/lib/download";
import { PRODUCT } from "@/config/vendor";
import { getErrorMessage } from "@/lib/errors";
import type {
  BaselineResource,
  BaselineResourceVerifyResult,
  BaselineVerifyResult,
  DriftedProperty,
} from "@/types/baselines";
import type { UnifiedCategoryDriftEntry } from "@/hooks/useUnifiedDriftStatus";

/** Status icon + tone reused for the per-resource summary rows */
function statusPresentation(status: BaselineResourceVerifyResult["status"]) {
  switch (status) {
    case "matches":
      return { Icon: CircleCheck, tone: "text-emerald-600 dark:text-emerald-400" };
    case "drifts":
      return { Icon: CircleX, tone: "text-red-600 dark:text-red-400" };
    case "missing":
      return { Icon: CircleHelp, tone: "text-muted-foreground" };
    case "error":
      return { Icon: CircleAlert, tone: "text-amber-600 dark:text-amber-400" };
  }
}

/**
 * Sort drifted resources within a category by their severity (critical
 * first). Resource-level severity is computed on the fly via
 * classifyDrift — the same engine the verify dialog uses, so the order
 * here matches the order admins see when they drill in.
 */
function sortByResourceSeverity(
  resources: BaselineResourceVerifyResult[],
): BaselineResourceVerifyResult[] {
  const onlyDrifts = resources.filter((r) => r.status === "drifts");
  return [...onlyDrifts].sort((a, b) => {
    const sa = severityRank(
      classifyDrift(a.resource.resourceType, a.driftedProperties).severity,
    );
    const sb = severityRank(
      classifyDrift(b.resource.resourceType, b.driftedProperties).severity,
    );
    return sb - sa;
  });
}

/**
 * Per-category panel in the unified Drift Overview. Renders:
 *   - Category header with active-posture pill
 *   - Quick status (matches / drifts / errors) summary
 *   - Drifted resources expanded with property-level diff
 *   - "Fix all" CTA when at least one drifted resource is writable
 */
function CategoryDriftPanel({
  entry,
  onApplyClick,
  onApplyProperty,
  applyingKey,
  isApplyingProperty,
  applyHoldReason,
}: {
  entry: UnifiedCategoryDriftEntry;
  onApplyClick: (verifyResult: BaselineVerifyResult) => void;
  onApplyProperty: (resource: BaselineResource, drift: DriftedProperty) => void;
  /** Composite key `${graphEndpoint}::${propertyName}` of the property being applied (or null) */
  applyingKey: string | null;
  /** Globally true while any per-property fix is in flight */
  isApplyingProperty: boolean;
  /** Why fixing is held (posture choices not known), or null */
  applyHoldReason: string | null;
}) {
  const navigate = useNavigate();

  // Error state — verify itself failed for this category
  if (!entry.result) {
    return (
      <Card className="border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30">
        <CardContent className="space-y-2 p-4 text-sm text-amber-800 dark:text-amber-300">
          <div className="font-medium">Could not verify category</div>
          <p className="text-xs">{entry.errorMessage}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate("/configuration/baselines")}
          >
            Open in Baselines
          </Button>
        </CardContent>
      </Card>
    );
  }

  const result = entry.result;
  const drifts = sortByResourceSeverity(result.resources);
  const matches = result.resources.filter((r) => r.status === "matches").length;
  const missing = result.resources.filter((r) => r.status === "missing").length;
  const errors = result.resources.filter((r) => r.status === "error" && !r.licenseRequired).length;
  const hasApplicable = drifts.some((r) => isResourceWritable(r.resource.writeScopes));

  const categoryClassification =
    drifts.length > 0
      ? classifyDrift(
          drifts[0].resource.resourceType,
          drifts[0].driftedProperties,
        )
      : null;

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        {/* Header: name + active posture + tier + quick counts */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">
                {result.category.displayName}
              </h3>
              <Badge variant="outline" className="text-[10px]">
                {result.posture.displayName}
              </Badge>
              {categoryClassification && (
                <DriftSeverityBadge
                  severity={categoryClassification.severity}
                  tier={categoryClassification.tier}
                  rationale={`Worst observed: ${categoryClassification.rationale}`}
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {result.category.summary}
            </p>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate("/configuration/baselines")}
            title="Switch posture or read the rationale"
          >
            <Library className="mr-1 h-3.5 w-3.5" />
            Manage
            <ChevronRight className="ml-0.5 h-3 w-3" />
          </Button>
        </div>

        {/* Compact status strip — same colours as KPI cards */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {drifts.length > 0 && (
            <Badge
              variant="outline"
              className="border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
            >
              {drifts.length} drift{drifts.length === 1 ? "" : "s"}
            </Badge>
          )}
          {matches > 0 && (
            <Badge
              variant="outline"
              className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              {matches} match{matches === 1 ? "" : "es"}
            </Badge>
          )}
          {missing > 0 && (
            <Badge variant="secondary">{missing} missing</Badge>
          )}
          {errors > 0 && (
            <Badge
              variant="outline"
              className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
            >
              {errors} error{errors === 1 ? "" : "s"}
            </Badge>
          )}
          {drifts.length === 0 && errors === 0 && (
            <span className="text-emerald-700 dark:text-emerald-400">
              All declared properties match this posture.
            </span>
          )}
        </div>

        {/* Drifted resources — property-level diff inline */}
        {drifts.map((r) => {
          const presentation = statusPresentation(r.status);
          const { Icon } = presentation;
          const cls = classifyDrift(
            r.resource.resourceType,
            r.driftedProperties,
          );
          const writable = isResourceWritable(r.resource.writeScopes);
          // Per-resource identity: graphEndpoint for singletons, plus the
          // check for aggregates. Required because aggregate siblings
          // share a graphEndpoint and would otherwise collide on React
          // keys + applyingKey decoding.
          const rKey = resourceKey(r.resource);
          // Decode which property name is currently in flight for THIS
          // resource so the right row spinner activates and others stay
          // disabled while the patch is running.
          const applyingForThisResource = applyingKey?.startsWith(`${rKey}::`)
            ? applyingKey.slice(rKey.length + 2)
            : null;
          return (
            <div
              key={rKey}
              className="space-y-2 rounded-md border bg-muted/20 p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Icon className={`h-4 w-4 shrink-0 ${presentation.tone}`} />
                <span className="text-sm font-medium">
                  {r.resource.displayName}
                </span>
                <DriftSeverityBadge
                  severity={cls.severity}
                  tier={cls.tier}
                  rationale={cls.rationale}
                />
                {!writable && !isAggregateKind(r.resource) && (
                  <Badge variant="outline" className="text-[10px]">
                    read-only
                  </Badge>
                )}
                {isAggregateKind(r.resource) && (
                  <Badge variant="outline" className="text-[10px]">
                    verify-only
                  </Badge>
                )}
                {/* Domain-page deep-link for aggregate resources — admins
                    fix individual role policies there with full per-role
                    context. One branch per aggregate type. */}
                {isAggregateKind(r.resource) &&
                  r.resource.aggregateCheck?.type === "pim-tier" && (
                    <Link
                      to="/tiering/pim"
                      className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                      title="Open the PIM page for per-role remediation"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open /tiering/pim
                    </Link>
                  )}
                {isAggregateKind(r.resource) &&
                  r.resource.aggregateCheck?.type === "ca-governance" && (
                    <Link
                      to="/tiering/ca"
                      className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                      title="Open the Conditional Access page for per-policy detail"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open /tiering/ca
                    </Link>
                  )}
                {!isAggregateKind(r.resource) && r.resource.portalUrl && (
                  <a
                    href={r.resource.portalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                    title="Open the matching settings blade in entra.microsoft.com"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Entra portal
                  </a>
                )}
              </div>
              <div className="font-mono text-[10px] text-muted-foreground">
                GET {r.resource.beta ? "beta " : ""}{r.resource.graphEndpoint}
              </div>
              <DriftDiffViewer
                driftedProperties={r.driftedProperties}
                onApplyProperty={
                  writable
                    ? (drift) => onApplyProperty(r.resource, drift)
                    : undefined
                }
                applyingPropertyName={applyingForThisResource}
                disableApply={isApplyingProperty}
                applyHoldReason={applyHoldReason}
              />
            </div>
          );
        })}

        {/* Per-resource error rows — separate from drifts because the
            admin's action item is different (fix the read, not the value) */}
        {/* A check the tenant's licence rules out has nothing to read or fix, so it stays neutral */}
        {result.resources
          .filter((r) => r.status === "error")
          .map((r) => (
            <div
              key={resourceKey(r.resource)}
              className={
                r.licenseRequired
                  ? "rounded-md border p-3 text-xs text-muted-foreground"
                  : "rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
              }
            >
              <div className="font-medium">{r.resource.displayName}</div>
              <p className="mt-0.5">{r.licenseRequired ? unavailableText(r.licenseRequired) : r.errorMessage}</p>
            </div>
          ))}

        {hasApplicable && (
          <div className="flex justify-end">
            <DisabledReason reason={applyHoldReason}>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => onApplyClick(result)}
                disabled={applyHoldReason !== null}
              >
                <Wrench className="mr-1.5 h-4 w-4" />
                Fix all
              </Button>
            </DisabledReason>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The scheduled block's content: a sentence (with a link or a failed run), or the result to list. */
type ScheduledCheckBody =
  | { text: string; link?: { to: string; label: string }; failedAt?: string | null }
  | { signal: Extract<DriftSignal, { state: "ran" }> };

/**
 * "Last scheduled check" (spec drift-signal, decisions 16, 17): what the
 * newest result of the switched-on Baseline Drift Reports found, with
 * severity and since when each check drifts, from the same source as the
 * start page's row. Every case the table names gets its own sentence, so an
 * unread or missing result never reads as "no drift".
 */
function ScheduledCheckBlock() {
  const automations = useAutomations();
  const body = ((): ScheduledCheckBody => {
    if (automations.isLoading) return { text: "Loading the last scheduled check…" };
    // The hook's own sentence ("Could not load automations: …"), never "no drift".
    if (automations.error)
      return { text: automations.refused ? "Scheduled checks are visible to IDemFlow Operators only." : automations.error };
    const signal = driftSignal(automations.automations);
    if (signal.state === "notSetUp")
      return {
        text: "No scheduled drift check is set up.",
        link: { to: `/automations/templates/${DRIFT_TEMPLATE_ID}/deploy`, label: "Set up the Baseline Drift Report" },
      };
    if (signal.state === "off")
      return { text: "The scheduled drift check is switched off.", link: { to: signal.link, label: "Open the job" } };
    if (signal.state === "neverRan") return { text: "No scheduled check has run yet.", failedAt: signal.failedAt };
    return { signal };
  })();

  if (!("signal" in body))
    return (
      <Card>
        <CardContent className="space-y-1 p-4 text-sm">
          <h2 className="font-semibold">Last scheduled check</h2>
          <p className="text-muted-foreground">
            {body.text}
            {body.link && (
              <>
                {" "}
                <Link to={body.link.to} className="text-primary hover:underline">
                  {body.link.label}
                </Link>
              </>
            )}
          </p>
          {body.failedAt && <FailedRunLine at={body.failedAt} />}
        </CardContent>
      </Card>
    );

  const { result, failedAt } = body.signal;
  const checks = driftedChecks(result);
  const unreadable = unreadableCategories(result);
  const checkedAt = formatDateTime(result.checkedAt);
  // As on the start page (decision 11a): a result older than twice its job's interval says so.
  const stale = driftResultStale(body.signal, new Date());
  return (
    <Card>
      <CardContent className="space-y-2 p-4 text-sm">
        <h2 className="font-semibold">Last scheduled check, {checkedAt}</h2>
        {failedAt && <FailedRunLine at={failedAt} />}
        {stale && (
          <p className="text-xs text-amber-700 dark:text-amber-300">Drift check has not run since {checkedAt}.</p>
        )}
        {checks.length === 0 ? (
          // Unknown is never "no drift": with an unreadable check, only the readable ones were clean.
          unreadable.length === 0 ? (
            <p className="text-emerald-700 dark:text-emerald-400">No drift in the last scheduled check, {checkedAt}.</p>
          ) : (
            <p>No drift in the checks the last scheduled check could read, {checkedAt}.</p>
          )
        ) : (
          <ul className="space-y-1">
            {checks.map((c) => (
              <li key={`${c.categoryId}/${c.resourceKey}`} className="flex flex-wrap items-center gap-2">
                {c.severity && <DriftSeverityBadge severity={c.severity} tier="unscored" />}
                <span className="font-medium">
                  {c.categoryName} · {c.name}
                </span>
                {c.since && <span className="text-xs text-muted-foreground">since {formatDate(c.since)}</span>}
                {c.unreadable && (
                  <span className="text-xs text-amber-700 dark:text-amber-300">could not be read in this run</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {unreadable.map((name) => (
          <p key={name} className="text-xs text-amber-700 dark:text-amber-300">
            Drift check: {name} could not be read.
          </p>
        ))}
      </CardContent>
    </Card>
  );
}

/** "The last run failed, <time>" (decision 17). */
function FailedRunLine({ at }: { at: string }) {
  return <p className="text-xs text-red-700 dark:text-red-300">The last run failed, {formatDateTime(at)}.</p>;
}

/**
 * /configuration — unified live drift dashboard.
 *
 * On mount, fans out direct-Graph verifies for every category's active
 * posture (see useUnifiedDriftStatus). Each category gets its own panel
 * with the property-level diff inline. "Fix all" patches all
 * drifted resources of a category in one go and re-runs the unified
 * verify so the admin sees the post-apply state immediately.
 *
 * Single source of truth — same engine as the Baselines catalog page.
 */
export function DriftOverviewPage() {
  const navigate = useNavigate();
  const { activeTenant } = useTenantContext();
  // While the registry loads, reads go to the home tenant, as the key says.
  const isHomeTenant = useActiveTenantKey() === "home";
  const { status, isRefreshing, error, refresh } = useUnifiedDriftStatus();
  const graphFetch = useGraphFetch();
  const { applyOne, isApplying } = useBaselineApply();
  const postures = useActivePostures();
  const { activePostureIds } = postures;
  const overrides = usePostureOverrides();
  const { getOverridesForPosture } = overrides;
  const choiceReads = [postures, overrides];
  // Held while the choices are unknown now, or were when `status` was verified.
  const applyHoldReason = postureChoicesHold(
    choiceReads,
    status?.verifiedOnKnownChoices ?? false,
  );
  const [applyContext, setApplyContext] =
    useState<BaselineVerifyResult | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(
    null,
  );

  /**
   * Tenant-wide override summary — counts customised leaves across
   * every category's active posture. Surfaces in the audit banner so
   * admins instantly see how far the tenant diverges from the shipped
   * recommendation. Critical for the "what's actually being checked?"
   * question when reviewing drift status.
   */
  const overrideSummary = useMemo(() => {
    let totalLeaves = 0;
    const categoriesWithOverrides: Array<{ id: string; displayName: string; count: number }> = [];
    for (const category of POSTURE_CATALOG) {
      const postureId =
        activePostureIds[category.id] ?? category.defaultPostureId;
      const count = countOverrideLeaves(
        getOverridesForPosture(category.id, postureId),
      );
      if (count > 0) {
        categoriesWithOverrides.push({
          id: category.id,
          displayName: category.displayName,
          count,
        });
        totalLeaves += count;
      }
    }
    return { totalLeaves, categoriesWithOverrides };
  }, [activePostureIds, getOverridesForPosture]);

  /**
   * Composite key `${graphEndpoint}::${propertyName}` of the per-
   * property fix currently in flight. Lets the matching row show a
   * spinner without blocking the rest of the page from rendering.
   */
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  /**
   * Check every category again, then download desired and live state of
   * the active tenant as one JSON file. The file is built from that run,
   * which is also the one the page then shows.
   */
  const handleExport = async () => {
    if (!activeTenant) return;
    setIsExporting(true);
    try {
      const [run, identity] = await Promise.all([
        refresh(),
        readTenantIdentity(graphFetch),
      ]);
      if (!run) {
        toast.error("Export did not finish", {
          description:
            "The check was overtaken by a newer one or failed, so no file was written. Export again.",
        });
        return;
      }
      const now = new Date();
      const outcome = buildConfigExport(run, {
        exportedAt: now.toISOString(),
        idemflowVersion: PRODUCT.version,
        tenant: {
          id: activeTenant.id,
          displayName: identity.displayName ?? activeTenant.displayName,
        },
      });
      if (outcome.kind !== "file") {
        toast.error(
          outcome.kind === "held" ? "Export held" : "Nothing could be read",
          // No file means nothing else on the page says why: keep it readable.
          { description: outcome.reason, duration: 15_000 },
        );
        return;
      }
      downloadFile(
        JSON.stringify(outcome.file, null, 2),
        configExportFilename(identity.defaultDomain ?? activeTenant.id, now),
        "application/json",
      );
      toast.success(
        "Configuration exported",
        outcome.unreadable > 0
          ? {
              description: `${outcome.unreadable} of ${outcome.file.resources.length} entries could not be read; their "error" field says why.`,
            }
          : undefined,
      );
    } catch (err) {
      toast.error("Export failed", { description: getErrorMessage(err) });
    } finally {
      setIsExporting(false);
    }
  };

  /**
   * Patch a single drifted leaf via direct Microsoft Graph and refresh
   * the unified drift status so the row disappears (or stays, with an
   * updated current value, if Microsoft rejected the change).
   */
  const handleApplyProperty = async (
    resource: BaselineResource,
    drift: DriftedProperty,
  ) => {
    // Use resourceKey() so aggregate siblings keep distinct applyingKeys
    // despite sharing graphEndpoint.
    const key = `${resourceKey(resource)}::${drift.propertyName}`;
    setApplyingKey(key);
    try {
      const result = await applyOne(resource, [drift]);
      if (result.outcome === "applied") {
        toast.success(`Fixed ${drift.propertyName}`);
      } else if (result.outcome === "failed") {
        toast.error(
          `${resource.displayName}: ${result.errorMessage ?? "Unknown error"}`,
        );
      } else if (result.outcome === "skipped") {
        toast.warning(
          `${resource.displayName}: ${result.skipReason ?? "Skipped"}`,
        );
      }
      await refresh();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setApplyingKey(null);
    }
  };

  // Pre-sort entries: categories with critical drifts come first, then
  // by drift count, finally tier-rank. Keeps the most-actionable items
  // at the top of the page.
  const sortedEntries = useMemo(() => {
    if (!status) return [];
    return [...status.entries].sort((a, b) => {
      const driftCount = (e: typeof a) =>
        e.result?.resources.filter((r) => r.status === "drifts").length ?? 0;
      const da = driftCount(a);
      const db = driftCount(b);
      if (da !== db) return db - da;
      return 0;
    });
  }, [status]);

  useEffect(() => {
    if (sortedEntries.length === 0) return;
    // Keep selection if current category still exists in new entries
    if (
      selectedCategoryId &&
      sortedEntries.some((e) => e.categoryId === selectedCategoryId)
    ) {
      return;
    }
    // Auto-select first entry with drifts, or first overall
    const firstDrifted = sortedEntries.find(
      (e) =>
        (e.result?.resources.filter((r) => r.status === "drifts").length ?? 0) >
        0,
    );
    setSelectedCategoryId((firstDrifted ?? sortedEntries[0]).categoryId);
  }, [sortedEntries, selectedCategoryId]);

  const selectedEntry = selectedCategoryId
    ? sortedEntries.find((e) => e.categoryId === selectedCategoryId) ?? null
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Drift Overview"
        actions={
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleExport}
                disabled={isRefreshing || isExporting || !activeTenant}
                aria-describedby="config-export-note"
              >
                {isExporting ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Download className="mr-1.5 h-4 w-4" />
                )}
                Export JSON
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={refresh}
                disabled={isRefreshing}
              >
                <RefreshCw
                  className={`mr-1.5 h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
                />
                Refresh
              </Button>
            </div>
            <p
              id="config-export-note"
              className="max-w-xs text-xs text-muted-foreground sm:text-right"
            >
              Contains your Conditional Access exclusions and break-glass
              accounts. Treat the file as T0 data.
            </p>
          </div>
        }
      />

      {/* Scope banner — names the tenant every verify and "Fix" on this
          page acts on. The active-tenant scope is otherwise only implied
          by the header switcher, which is hidden entirely on single-tenant
          installs. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Badge variant="outline" className="gap-1.5 py-1">
          <Building2 className="h-3.5 w-3.5" />
          Active tenant: {activeTenant?.displayName ?? "—"}
        </Badge>
      </div>

      <p className="max-w-3xl text-sm text-muted-foreground">
        Where the tenant&apos;s settings differ from the postures you chose:
        the last scheduled check of the home tenant, then a live check of the
        active tenant, where you can fix what drifted.
      </p>

      {/* The drift report checks the home tenant only (spec drift-signal, decision 17). */}
      {isHomeTenant && <ScheduledCheckBlock />}

      {/* Tenant-wide override audit banner — surfaces every category
          where the admin diverged from the shipped recommendation. The
          drift below verifies against the EFFECTIVE desired (recommendation
          + override), so this banner answers the implicit question
          "what's actually being checked?" without making the admin
          open every category card. */}
      {overrideSummary.totalLeaves > 0 && (
        <Card className="border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30">
          <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm text-amber-900 dark:text-amber-200">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-medium">
                <ShieldAlert className="h-4 w-4" />
                {overrideSummary.totalLeaves} active override
                {overrideSummary.totalLeaves === 1 ? "" : "s"} on{" "}
                {overrideSummary.categoriesWithOverrides.length} categor
                {overrideSummary.categoriesWithOverrides.length === 1 ? "y" : "ies"}
              </div>
              <p className="text-xs">
                Drift below is computed against your customised desired
                state, not the shipped recommendation. Categories with
                overrides:{" "}
                {overrideSummary.categoriesWithOverrides
                  .map((c) => `${c.displayName} (${c.count})`)
                  .join(", ")}
                .
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate("/configuration/baselines")}
            >
              <Library className="mr-1.5 h-4 w-4" />
              Manage overrides
            </Button>
          </CardContent>
        </Card>
      )}

      {postureChoicesUnreadable(choiceReads) && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
          {POSTURE_CHOICES_UNREADABLE}
        </p>
      )}

      {error && !isRefreshing && (
        <Card className="border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30">
          <CardContent className="space-y-2 p-4 text-sm text-red-800 dark:text-red-300">
            <div className="font-medium">Could not refresh drift status</div>
            <p>{error}</p>
          </CardContent>
        </Card>
      )}

      {/* KPI strip — totals across every category */}
      {status && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            title="Drifted resources"
            value={status.totals.drifts}
            subtitle={
              status.totals.drifts > 0 ? "Action required" : "No drift"
            }
            icon={ShieldAlert}
          />
          <KpiCard
            title="Drifted properties"
            value={status.totals.driftedProperties}
            subtitle="Across all categories"
            icon={Radar}
          />
          <KpiCard
            title="Matches"
            value={status.totals.matches}
            subtitle="Resources at desired state"
            icon={CircleCheck}
          />
          <KpiCard
            title="Errors"
            value={status.totals.errors}
            subtitle={
              status.totals.errors > 0
                ? "Verify could not complete"
                : "All categories verified"
            }
            icon={CircleAlert}
          />
        </div>
      )}

      {/* Loading state on first mount */}
      {!status && isRefreshing && (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      )}

      {/* Per-category panels — two-panel layout */}
      {status && (
        <div className="flex gap-6 items-start">
          {/* Left: sticky category list */}
          <div className="w-72 shrink-0 sticky top-4 self-start">
            <DriftCategorySummaryList
              entries={sortedEntries}
              selectedId={selectedCategoryId}
              onSelect={setSelectedCategoryId}
            />
          </div>

          {/* Right: full drift panel for selected category */}
          <div className="flex-1 min-w-0">
            {selectedEntry && (
              <CategoryDriftPanel
                key={selectedEntry.categoryId}
                entry={selectedEntry}
                onApplyClick={setApplyContext}
                onApplyProperty={handleApplyProperty}
                applyingKey={applyingKey}
                isApplyingProperty={isApplying}
                applyHoldReason={applyHoldReason}
              />
            )}
          </div>
        </div>
      )}

      {status && (
        <p className="text-right text-[10px] text-muted-foreground">
          Last refreshed{" "}
          {status.lastRefreshedAt
            ? new Date(status.lastRefreshedAt).toLocaleTimeString()
            : "—"}
        </p>
      )}

      {/* Apply confirmation overlay. After apply, we re-run the unified
          verify so every category panel reflects the post-apply truth. */}
      <ApplyBaselineDialog
        verifyResult={applyContext}
        onClose={() => setApplyContext(null)}
        onApplied={async () => {
          setApplyContext(null);
          await refresh();
        }}
      />
    </div>
  );
}
