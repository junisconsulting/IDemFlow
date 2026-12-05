import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TIER_WARNING } from "@/lib/tiers";
import type { Automation } from "@/types/automation";

interface DeleteAutomationDialogProps {
  automation: Automation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * Destructive confirmation dialog for deleting an automation.
 * For T0 and T1 automations the admin must type the automation name to confirm,
 * preventing accidental deletion of workflows that affect high-privilege resources.
 */
export function DeleteAutomationDialog({
  automation,
  open,
  onOpenChange,
  onConfirm,
}: DeleteAutomationDialogProps) {
  const [confirmText, setConfirmText] = useState("");
  const isHighTier = automation.tier === "t0" || automation.tier === "t1";

  /** Whether the confirmation requirements are met */
  const canDelete = isHighTier
    ? confirmText === automation.name
    : true;

  /** Reset the confirmation field when the dialog is opened or closed */
  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setConfirmText("");
    }
    onOpenChange(nextOpen);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete Automation</DialogTitle>
          <DialogDescription>
            This action cannot be undone. The automation and all its configuration
            will be permanently removed.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-sm">
            You are about to delete{" "}
            <span className="font-bold">{automation.name}</span>.
            All scheduled executions will stop immediately.
          </p>

          {/* Tier warning banner for T0/T1 automations */}
          {isHighTier && (
            <div
              className={`flex items-start gap-3 rounded-md border p-3 ${TIER_WARNING[automation.tier]}`}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="text-sm">
                This automation targets high-privilege resources. Deletion is
                irreversible and may leave governance gaps if no replacement is
                configured.
              </p>
            </div>
          )}

          {/* Name confirmation required for T0/T1 */}
          {isHighTier && (
            <div className="grid gap-2">
              <Label htmlFor="confirm-name">
                Type <span className="font-mono font-bold">{automation.name}</span> to
                confirm
              </Label>
              <Input
                id="confirm-name"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="Type the automation name"
              />
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={onConfirm}
            disabled={!canDelete}
          >
            Delete Automation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
