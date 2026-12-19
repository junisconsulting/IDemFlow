import { AlertTriangle, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TIER_LABEL_SHORT, TIER_WARNING } from "@/lib/tiers";
import type { Automation } from "@/types/automation";

interface RunNowDialogProps {
  automation: Automation;
  /** The template changes nothing in the tenant (e.g. the baseline drift report) */
  readOnly?: boolean;
  /** What Live mode does: for a read-only template when not the default mailing, else the template's own tenant change */
  liveEffect?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  isRunning: boolean;
}

/**
 * Confirmation dialog shown before triggering an immediate automation run.
 * For T0 and T1 automations a tier-colored warning banner is displayed
 * because these tiers affect high-privilege or management-plane resources —
 * except for read-only templates, where that warning would be false: they
 * only read the tenant, so the dialog says what they DO touch (mail).
 */
export function RunNowDialog({
  automation,
  readOnly = false,
  liveEffect,
  open,
  onOpenChange,
  onConfirm,
  isRunning,
}: RunNowDialogProps) {
  const isDryRun = (automation.executionMode ?? "dry-run") === "dry-run";
  // A Dry Run changes nothing, so the high-privilege warning applies to Live runs only.
  const isHighTier = !readOnly && !isDryRun && (automation.tier === "t0" || automation.tier === "t1");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Trigger Manual Run</DialogTitle>
          <DialogDescription>
            You are about to execute this automation immediately, outside of its
            regular schedule.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Automation name displayed prominently */}
          <p className="text-base font-semibold">{automation.name}</p>

          {/* Tier warning banner for T0/T1 automations */}
          {isHighTier && (
            <div
              className={`flex items-start gap-3 rounded-md border p-3 ${TIER_WARNING[automation.tier]}`}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="text-sm">
                <p className="font-medium">
                  This automation targets {TIER_LABEL_SHORT[automation.tier]} resources.
                </p>
                <p className="mt-1">
                  {liveEffect ?? "Manual execution will immediately affect high-privilege resources."} Make sure you
                  understand the impact before proceeding.
                </p>
              </div>
            </div>
          )}

          {!readOnly && isDryRun && (
            <p className="text-sm text-muted-foreground">
              This automation is in Dry Run mode: it reports what it would do and changes nothing
              in your tenant.
            </p>
          )}

          {readOnly && (
            <p className="text-sm text-muted-foreground">
              This automation only reads your tenant. In Live mode it{" "}
              {liveEffect ?? "mails its recipients if the result changed since the last run"}.
              In Dry Run mode only the preview recipients get a copy.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isRunning}
          >
            Cancel
          </Button>
          <Button onClick={onConfirm} disabled={isRunning}>
            {isRunning ? (
              "Running..."
            ) : (
              <>
                <Play className="h-4 w-4" />
                Run Now
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
