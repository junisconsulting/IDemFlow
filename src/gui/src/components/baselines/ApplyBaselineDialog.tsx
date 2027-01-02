import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Wrench } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { Badge } from "@/components/ui/badge";
import { useBaselineApply } from "@/hooks/useBaselineApply";
import { isResourceWritable } from "@/lib/baselines/baselineApply";
import { fixConsequence } from "@/lib/baselines/knownPropertyValues";
import { getErrorMessage } from "@/lib/errors";
import type {
  BaselineApplyResult,
  BaselineVerifyResult,
} from "@/types/baselines";

interface ApplyBaselineDialogProps {
  /** When non-null, the dialog is open with this verify result as context */
  verifyResult: BaselineVerifyResult | null;
  /** Closes the dialog (cancel or after apply finishes) */
  onClose: () => void;
  /**
   * Called after a successful apply so the parent (VerifyBaselineDialog)
   * can re-run verify and refresh the displayed state.
   */
  onApplied: (result: BaselineApplyResult) => Promise<void> | void;
}

/** Short form of resource state used in the confirmation preview */
interface ResourcePreview {
  displayName: string;
  graphEndpoint: string;
  beta?: true;
  driftedPropertyNames: string[];
  /** What the admin loses by these writes, one sentence each */
  consequences: string[];
  willApply: boolean;
  skipReason?: string;
}

/**
 * Build the preview rows for the confirmation. Each verify-result
 * resource maps to one preview row; resources without writeScopes are
 * shown explicitly as `skipped` so the admin sees that the apply will
 * NOT touch them (avoids surprise when verify reports drift on a
 * read-only resource and apply leaves it alone).
 */
function buildPreview(verifyResult: BaselineVerifyResult): ResourcePreview[] {
  return verifyResult.resources
    .filter((r) => r.status === "drifts")
    .map((r) => {
      const writable = isResourceWritable(r.resource.writeScopes);
      return {
        displayName: r.resource.displayName,
        graphEndpoint: r.resource.graphEndpoint,
        beta: r.resource.beta,
        driftedPropertyNames: r.driftedProperties.map((p) => p.propertyName),
        consequences: r.driftedProperties.flatMap((p) => fixConsequence(p.propertyName, p.desiredValue) ?? []),
        willApply: writable,
        skipReason: writable
          ? undefined
          : "IDemFlow checks this setting but does not write it. Change it in the Microsoft Entra admin center.",
      };
    });
}

/**
 * Destructive-action confirmation for applying a baseline.
 *
 * Surfaces three pieces of context BEFORE the user commits:
 *   1. Tier of the template (visual emphasis follows the same red/amber/blue
 *      hierarchy as the rest of the EAM module)
 *   2. List of resources that WILL be patched, with their drifted property
 *      names — admins see exactly what's about to change
 *   3. Resources that will be SKIPPED (read-only built-ins) — no surprise
 *      when verify reports drift but apply doesn't fix them
 *
 * Apply runs sequentially via useBaselineApply. After completion, the
 * parent dialog re-runs verify automatically; we don't try to render an
 * apply result inline here — that would compete with the post-apply
 * verify view.
 */
export function ApplyBaselineDialog({
  verifyResult,
  onClose,
  onApplied,
}: ApplyBaselineDialogProps) {
  const { applyAll, isApplying, progressIndex, holdReason } = useBaselineApply();
  const [hasConfirmed, setHasConfirmed] = useState(false);

  const open = verifyResult !== null;
  const preview = verifyResult ? buildPreview(verifyResult) : [];
  const writableCount = preview.filter((p) => p.willApply).length;
  const totalProperties = preview
    .filter((p) => p.willApply)
    .reduce((sum, p) => sum + p.driftedPropertyNames.length, 0);

  const handleApply = async () => {
    if (!verifyResult) return;
    setHasConfirmed(true);
    try {
      const result = await applyAll(verifyResult);
      const appliedRes = result.resources.filter((r) => r.outcome === "applied");
      const failedRes = result.resources.filter((r) => r.outcome === "failed");

      if (failedRes.length === 0) {
        toast.success(
          `Applied ${result.appliedCount} change${
            result.appliedCount === 1 ? "" : "s"
          } to ${appliedRes.length} resource${
            appliedRes.length === 1 ? "" : "s"
          }`,
        );
      } else if (appliedRes.length > 0) {
        toast.warning(
          `Partial success: ${result.appliedCount} change${
            result.appliedCount === 1 ? "" : "s"
          } applied, ${failedRes.length} resource${
            failedRes.length === 1 ? "" : "s"
          } failed`,
        );
      } else {
        toast.error(
          `Apply failed for ${failedRes.length} resource${
            failedRes.length === 1 ? "" : "s"
          }`,
        );
      }

      // Surface per-resource error messages individually so the admin
      // can act on each one without scrolling through the dialog body.
      for (const f of failedRes) {
        toast.error(
          `${f.resource.displayName}: ${f.errorMessage ?? "Unknown error"}`,
        );
      }

      await onApplied(result);
      onClose();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setHasConfirmed(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && !isApplying) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wrench className="h-5 w-5" />
            Apply baseline changes?
          </DialogTitle>
          <DialogDescription>
            This will PATCH the listed properties directly via Microsoft
            Graph using your delegated permissions. Microsoft Graph
            re-validates your directory role on every call — you can only
            change what your roles already allow.
          </DialogDescription>
        </DialogHeader>

        {/* Tier badge + summary line */}
        {verifyResult && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950/30">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-700 dark:text-red-400" />
            <Badge
              variant="outline"
              className={
                verifyResult.category.tier === "T0"
                  ? "border-red-300 bg-red-100 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                  : verifyResult.category.tier === "T1"
                    ? "border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
                    : "border-blue-300 bg-blue-100 text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
              }
            >
              {verifyResult.category.tier}
            </Badge>
            <span className="font-medium">
              {verifyResult.category.displayName}
              <span className="ml-1 font-normal text-muted-foreground">
                · {verifyResult.posture.displayName}
              </span>
            </span>
            <span className="text-muted-foreground">
              · {totalProperties} propert{totalProperties === 1 ? "y" : "ies"}{" "}
              across {writableCount} resource{writableCount === 1 ? "" : "s"}
            </span>
          </div>
        )}

        {/* Per-resource preview — what will run, in order */}
        <div className="space-y-2">
          {preview.map((p, idx) => (
            <div
              key={p.graphEndpoint}
              className={`rounded-md border p-3 text-sm ${
                progressIndex === idx
                  ? "border-primary bg-primary/5"
                  : !p.willApply
                    ? "bg-muted/40"
                    : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{p.displayName}</span>
                {progressIndex === idx ? (
                  <span className="flex items-center gap-1 text-xs text-primary">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Applying…
                  </span>
                ) : p.willApply ? (
                  <Badge variant="secondary" className="text-xs">
                    {p.driftedPropertyNames.length} change
                    {p.driftedPropertyNames.length === 1 ? "" : "s"}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-xs">
                    Skipped
                  </Badge>
                )}
              </div>
              <div className="mt-1 font-mono text-[10px] text-muted-foreground">
                PATCH {p.beta ? "beta " : ""}{p.graphEndpoint}
              </div>
              {p.willApply && (
                <ul className="mt-1.5 flex flex-wrap gap-1">
                  {p.driftedPropertyNames.map((name) => (
                    <li
                      key={name}
                      className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      {name}
                    </li>
                  ))}
                </ul>
              )}
              {p.willApply &&
                p.consequences.map((text) => (
                  <p key={text} className="mt-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                    {text}
                  </p>
                ))}
              {!p.willApply && p.skipReason && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {p.skipReason}
                </p>
              )}
            </div>
          ))}
        </div>

        <DialogFooter className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isApplying}
          >
            Cancel
          </Button>
          <DisabledReason reason={holdReason}>
            <Button
              variant="destructive"
              onClick={handleApply}
              disabled={isApplying || writableCount === 0 || hasConfirmed || holdReason !== null}
            >
              {isApplying && (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              )}
              Apply {totalProperties} change{totalProperties === 1 ? "" : "s"}
            </Button>
          </DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
