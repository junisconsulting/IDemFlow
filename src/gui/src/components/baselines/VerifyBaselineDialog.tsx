import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CircleCheck,
  CircleX,
  Loader2,
  RefreshCw,
  ScanSearch,
  CircleAlert,
  CircleHelp,
  ExternalLink,
  Wrench,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { DriftDiffViewer } from "@/components/baselines/DriftDiffViewer";
import { DriftSeverityBadge } from "@/components/baselines/DriftSeverityBadge";
import { ApplyBaselineDialog } from "@/components/baselines/ApplyBaselineDialog";
import { AppPolicyExceptions } from "@/components/baselines/AppPolicyExceptions";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { useBaselineVerify } from "@/hooks/useBaselineVerify";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import { classifyDrift } from "@/lib/baselines/driftSeverity";
import { isResourceWritable } from "@/lib/baselines/baselineApply";
import { enumerateDesiredLeaves } from "@/lib/baselines/baselineDiff";
import { applyOverridesToPosture } from "@/lib/baselines/postureOverrides";
import { applyCaGovernanceToPosture } from "@/lib/baselines/caGovernanceInjector";
import {
  postureChoicesHold,
  postureChoicesSettled,
  postureChoicesUnreadable,
  POSTURE_CHOICES_UNREADABLE,
  type PostureChoicesRead,
} from "@/lib/baselines/postureChoices";
import { useCaGovernance } from "@/hooks/useCaGovernance";
import { useActiveTenantId } from "@/contexts/TenantContext";
import { isAggregateKind, resourceKey } from "@/lib/baselines/resourceKey";
import { unavailableText } from "@/lib/baselines/verifyPosture";
import { getErrorMessage } from "@/lib/errors";
import type {
  BaselineCategory,
  BaselinePosture,
  BaselineResourceVerifyResult,
  BaselineVerifyResult,
} from "@/types/baselines";

interface VerifyBaselineDialogProps {
  category: BaselineCategory;
  posture: BaselinePosture;
  /** Read state of the active-posture choice `posture` was picked from */
  activePostureRead: PostureChoicesRead;
  /** Optional alternative trigger label — defaults to "Verify now" */
  triggerLabel?: string;
}

/**
 * Render any JSON value as a compact, scannable string for the
 * verified-properties chip list. Mirrors the formatter in
 * DriftDiffViewer so the same value renders identically on both views.
 */
function formatChipValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "—";
  if (typeof value === "string") return value === "" ? '""' : value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Colour + icon for a per-resource verify result */
function statusPresentation(result: BaselineResourceVerifyResult) {
  if (result.licenseRequired) {
    return { Icon: CircleHelp, tone: "text-muted-foreground", label: "Not available" };
  }
  switch (result.status) {
    case "matches":
      return {
        Icon: CircleCheck,
        tone: "text-emerald-600 dark:text-emerald-400",
        label: "Matches",
      };
    case "drifts":
      return {
        Icon: CircleX,
        tone: "text-red-600 dark:text-red-400",
        label: "Drift",
      };
    case "missing":
      return {
        Icon: CircleHelp,
        tone: "text-muted-foreground",
        label: "Missing",
      };
    case "error":
      return {
        Icon: CircleAlert,
        tone: "text-amber-600 dark:text-amber-400",
        label: "Error",
      };
  }
}

/**
 * Per-resource result block. Drifted resources expand to show the
 * property-level diff via the existing DriftDiffViewer; matched and
 * missing resources collapse to a one-line status line.
 */
function ResourceResultBlock({
  result,
}: {
  result: BaselineResourceVerifyResult;
}) {
  const presentation = statusPresentation(result);
  const { Icon } = presentation;

  const classification =
    result.status === "drifts"
      ? classifyDrift(result.resource.resourceType, result.driftedProperties)
      : null;

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Icon className={`h-4 w-4 shrink-0 ${presentation.tone}`} />
          <span className="text-sm font-semibold">
            {result.resource.displayName}
          </span>
          <Badge variant="secondary" className="text-xs">
            {presentation.label}
          </Badge>
          {classification && (
            <DriftSeverityBadge
              severity={classification.severity}
              tier={classification.tier}
              rationale={classification.rationale}
            />
          )}
          {!isAggregateKind(result.resource) && result.resource.portalUrl && (
            <a
              href={result.resource.portalUrl}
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
          GET {result.resource.beta ? "beta " : ""}{result.resource.graphEndpoint}
        </div>

        {result.status === "drifts" && (
          <DriftDiffViewer driftedProperties={result.driftedProperties} />
        )}

        {result.status === "matches" && (() => {
          // Make the green check concrete: list every leaf this verify
          // confirmed and the value the live tenant returned. Without
          // this, "Matches" is ambiguous when postures intentionally
          // disable resources (e.g. SMS desired=disabled looks the same
          // as FIDO2 desired=enabled, and admins have to remember which
          // is which).
          // CA governance's desired values are whole lists (policies, break-glass ids,
          // naming segments): as chips each would be one JSON string, so it gets the sentence.
          const leaves =
            result.resource.aggregateCheck?.type === "ca-governance"
              ? []
              : enumerateDesiredLeaves(result.resource.desired);
          if (leaves.length === 0) {
            return (
              <p className="text-xs text-muted-foreground">
                Every declared property matches the live tenant state.
              </p>
            );
          }
          return (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                {result.resource.comparison
                  ? "Verified — the live tenant state is at least as strict as every value below:"
                  : "Verified — every value below matches the live tenant state:"}
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {leaves.map((leaf) => (
                  <li
                    key={leaf.propertyName}
                    className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[11px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"
                  >
                    <span className="font-semibold">{leaf.propertyName}</span>
                    <span className="mx-1 opacity-60">=</span>
                    <span>{formatChipValue(leaf.desiredValue)}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })()}

        {result.status === "missing" && (
          <p className="text-xs text-muted-foreground">
            {result.errorMessage}
          </p>
        )}

        {result.licenseRequired ? (
          <p className="text-xs text-muted-foreground">{unavailableText(result.licenseRequired)}</p>
        ) : (
          result.status === "error" && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              {result.errorMessage}
            </p>
          )
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Verify a posture against the live tenant via direct Microsoft Graph.
 *
 * Opens, fires the parallel GETs as soon as the instance's posture choices
 * and CA governance store are read (no second click for verify), and
 * renders one card per resource. When at least one
 * drifted resource is writable, the footer surfaces an "Fix all"
 * button that opens the ApplyBaselineDialog overlay; after apply
 * completes, the dialog re-runs verify so the admin sees the post-apply
 * state without dismissing.
 */
export function VerifyBaselineDialog({
  category,
  posture,
  activePostureRead,
  triggerLabel = "Verify now",
}: VerifyBaselineDialogProps) {
  const { verify, isVerifying } = useBaselineVerify();
  const overrides = usePostureOverrides();
  const { getOverridesForPosture } = overrides;
  const choiceReads = [overrides, activePostureRead];
  const caGovernance = useCaGovernance();
  const { forTenant } = caGovernance;
  const activeTenantId = useActiveTenantId();
  const [open, setOpen] = useState(false);
  // The check that opening the dialog asks for, until the reads it depends on
  // have settled: a run on "still reading" would leave the CA rows saying so
  // until Re-check, because the dialog never re-runs on its own.
  const [verifyQueued, setVerifyQueued] = useState(false);
  const readsSettled = postureChoicesSettled([...choiceReads, caGovernance]);
  const [result, setResult] = useState<BaselineVerifyResult | null>(null);
  const [applyContext, setApplyContext] =
    useState<BaselineVerifyResult | null>(null);
  // Whether `result` was verified on known posture choices. One verified on
  // the fallback stays wrong after they arrive, so "Fix all" waits for a re-check.
  const [verifiedOnKnownChoices, setVerifiedOnKnownChoices] = useState(false);

  const runVerify = async () => {
    const choicesKnown = choiceReads.every((r) => r.known);
    try {
      // Merge admin overrides on top of the shipped recommendation
      // before verifying. The dialog and the Drift Overview share this
      // pattern so both views show the same "effective" desired state.
      // The CA governance injector runs after it — its config is
      // tenant-keyed and lands on aggregate resources that share one
      // endpoint, which the override merger deliberately skips.
      const effectivePosture = applyCaGovernanceToPosture(
        applyOverridesToPosture(
          posture,
          getOverridesForPosture(category.id, posture.id),
        ),
        forTenant(activeTenantId),
      );
      const r = await verify(category, effectivePosture);
      setResult(r);
      setVerifiedOnKnownChoices(choicesKnown);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setResult(null);
      setVerifyQueued(true);
    }
  };

  useEffect(() => {
    if (!open || !verifyQueued || !readsSettled) return;
    setVerifyQueued(false);
    void runVerify();
    // runVerify is rebuilt every render; this render's copy already sees the settled reads.
  }, [open, verifyQueued, readsSettled]);

  const hasApplicableDrifts =
    result !== null &&
    result.resources.some(
      (r) => r.status === "drifts" && isResourceWritable(r.resource.writeScopes),
    );

  const fixHold = postureChoicesHold(choiceReads, verifiedOnKnownChoices);

  const summary = result
    ? {
        matches: result.resources.filter((r) => r.status === "matches").length,
        drifts: result.resources.filter((r) => r.status === "drifts").length,
        missing: result.resources.filter((r) => r.status === "missing").length,
        errors: result.errorCount,
      }
    : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <ScanSearch className="mr-1.5 h-4 w-4" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {category.displayName}
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              · {posture.displayName}
            </span>
          </DialogTitle>
          <DialogDescription>
            Verifies the {posture.displayName.toLowerCase()} posture against
            the live tenant state via direct Microsoft Graph reads.
            Properties not declared by this posture are not checked.
          </DialogDescription>
        </DialogHeader>

        {postureChoicesUnreadable(choiceReads) && (
          <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
            {POSTURE_CHOICES_UNREADABLE}
          </p>
        )}

        {summary && (
          <Card>
            <CardContent className="flex flex-wrap items-center gap-3 p-3 text-xs">
              <Badge
                variant="outline"
                className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
              >
                {summary.matches} match{summary.matches === 1 ? "" : "es"}
              </Badge>
              {summary.drifts > 0 && (
                <Badge
                  variant="outline"
                  className="border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                >
                  {summary.drifts} drift{summary.drifts === 1 ? "" : "s"}
                </Badge>
              )}
              {summary.missing > 0 && (
                <Badge variant="secondary">{summary.missing} missing</Badge>
              )}
              {summary.errors > 0 && (
                <Badge
                  variant="outline"
                  className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
                >
                  {summary.errors} error{summary.errors === 1 ? "" : "s"}
                </Badge>
              )}
              <span className="text-muted-foreground">
                {result!.totalDriftedProperties} drifted propert
                {result!.totalDriftedProperties === 1 ? "y" : "ies"} total
              </span>
            </CardContent>
          </Card>
        )}

        {(isVerifying || verifyQueued) && !result && (
          <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            Verifying {posture.resources.length} resource
            {posture.resources.length === 1 ? "" : "s"}…
          </div>
        )}

        {result && (
          <div className="space-y-3">
            {result.resources.map((r) => (
              <ResourceResultBlock key={resourceKey(r.resource)} result={r} />
            ))}
            {category.id === "app-policies" && (
              <AppPolicyExceptions
                verifiedAt={result.verifiedAt}
                defaultPolicy={result.resources.find((r) => r.resource.comparison === "app-management-policy")?.actual}
              />
            )}
          </div>
        )}

        <Separator />

        <DialogFooter className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
          {result && (
            <span className="text-xs text-muted-foreground">
              Verified at {new Date(result.verifiedAt).toLocaleTimeString()}
            </span>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={runVerify}
              disabled={isVerifying || verifyQueued}
            >
              <RefreshCw
                className={`mr-1.5 h-4 w-4 ${isVerifying ? "animate-spin" : ""}`}
              />
              Re-check
            </Button>
            {hasApplicableDrifts && (
              <DisabledReason reason={fixHold}>
                <Button
                  variant="destructive"
                  onClick={() => result && setApplyContext(result)}
                  disabled={isVerifying || fixHold !== null}
                >
                  <Wrench className="mr-1.5 h-4 w-4" />
                  Fix all
                </Button>
              </DisabledReason>
            )}
            <Button onClick={() => setOpen(false)}>Close</Button>
          </div>
        </DialogFooter>
      </DialogContent>

      {/* Apply confirmation overlays the verify dialog. After apply
          completes, we close the apply dialog AND re-run verify so the
          admin immediately sees the post-apply state. */}
      <ApplyBaselineDialog
        verifyResult={applyContext}
        onClose={() => setApplyContext(null)}
        onApplied={async () => {
          setApplyContext(null);
          await runVerify();
        }}
      />
    </Dialog>
  );
}
