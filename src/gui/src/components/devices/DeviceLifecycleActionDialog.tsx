import { useState, useCallback } from "react";
import { toast } from "sonner";
import { AlertCircle, Loader2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useDeviceLifecycleNotification } from "@/hooks/useDeviceLifecycleNotification";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import type { Device } from "@/types/device";

interface DeviceLifecycleActionDialogProps {
  device: Device | null;
  mode: "disable" | "delete";
  onOpenChange: (open: boolean) => void;
  onAction: (device: Device) => Promise<void>;
  onCompleted?: () => void;
}

export function DeviceLifecycleActionDialog({
  device,
  mode,
  onOpenChange,
  onAction,
  onCompleted,
}: DeviceLifecycleActionDialogProps) {
  const { sendDeviceLifecycleNotification } = useDeviceLifecycleNotification();
  // Hold until backendAuthMode (the notify send path) is read, before the Graph action runs.
  const { configHold } = useSettings();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [gracePeriodDays, setGracePeriodDays] = useState("30");
  const [recipientOverride, setRecipientOverride] = useState("");

  const open = device !== null;

  // Only an owner with a mailbox: a sign-in name is no address, and a mail to a mailbox-less
  // account (an admin account) never arrives. The list read's default projection has no otherMails.
  const mailEnabledOwners = device?.registeredOwners.filter((o) => !!o.mail) ?? [];

  const handleSubmit = useCallback(async () => {
    if (!device) return;

    // Check the recipients before the Graph action, so a device is never
    // changed without someone to notify. The admin-typed override is always a
    // plain string[] of addresses; when empty we fall back to the
    // registered owners. Keeping the override list as its own
    // string[] variable avoids mixing it with the owner objects.
    const overrideRecipients = recipientOverride
      .split(/[,;\s]+/)
      .map((r) => r.trim())
      .filter(Boolean);

    if (overrideRecipients.length === 0 && mailEnabledOwners.length === 0) {
      toast.error("No recipients found. Cannot send notification.");
      return;
    }

    setIsSubmitting(true);
    try {
      // 1. Perform the Graph action first
      await onAction(device);

      // 2. Then send the notification
      try {
        const response = await sendDeviceLifecycleNotification({
          actionType: mode,
          device,
          owners: mailEnabledOwners,
          recipientOverride:
            overrideRecipients.length > 0 ? overrideRecipients : undefined,
          gracePeriodDays: Math.max(1, Math.min(365, parseInt(gracePeriodDays) || 30)),
        });

        if (response.totalFailed > 0) {
          toast.warning(
            `Sent to ${response.totalSent}/${response.totalSent + response.totalFailed} recipients`
          );
        } else {
          toast.success(
            `${mode === "delete" ? "Deleted" : "Disabled"} device and notified ${response.totalSent} owner(s)`
          );
        }
      } catch (notifErr) {
        toast.error(
          `Device ${mode === "delete" ? "deleted" : "disabled"} but notification failed: ${notifErr instanceof Error ? notifErr.message : String(notifErr)}`
        );
      }

      onOpenChange(false);
      onCompleted?.();
    } catch (err) {
      toast.error(
        `Failed to ${mode} device: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsSubmitting(false);
    }
  }, [device, mode, onAction, mailEnabledOwners, recipientOverride, gracePeriodDays, sendDeviceLifecycleNotification, onOpenChange, onCompleted]);

  if (!device) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {mode === "delete" ? "Delete & Notify" : "Disable & Notify"}
          </DialogTitle>
          <DialogDescription>
            Notify registered owners about this action.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Device Identity */}
          <div className="rounded-lg bg-muted p-3">
            <p className="text-sm font-semibold">{device.displayName}</p>
            <p className="text-xs font-mono text-muted-foreground">
              {device.deviceId}
            </p>
            <p className="text-xs text-muted-foreground">
              {device.operatingSystem || "Unknown OS"}
            </p>
          </div>

          {/* What happens */}
          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertDescription className="text-sm">
              {mode === "delete"
                ? "The device is moved to the Entra ID recycle bin and stays restorable for 30 days. Registered owners will be notified."
                : "The device will be disabled and cannot authenticate. Registered owners will be notified."}
            </AlertDescription>
          </Alert>

          {/* Recipients */}
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Recipients</Label>
            {mailEnabledOwners.length > 0 ? (
              <div className="space-y-2">
                {mailEnabledOwners.map((owner) => (
                  <div key={owner.id} className="flex items-start gap-2">
                    <Checkbox checked disabled className="mt-1" />
                    <div className="flex-1">
                      <p className="text-sm font-medium">{owner.displayName}</p>
                      <p className="text-xs text-muted-foreground">
                        {owner.mail}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-amber-600 font-medium">
                No mail-enabled owners found.
              </p>
            )}
          </div>

          {/* Override recipients */}
          <div className="space-y-2">
            <Label htmlFor="override" className="text-sm">
              Recipients instead of the owners (comma/semicolon/space separated)
            </Label>
            <Input
              id="override"
              placeholder="user@example.com; another@example.com"
              value={recipientOverride}
              onChange={(e) => setRecipientOverride(e.target.value)}
              className="text-sm"
              disabled={isSubmitting}
            />
            <p className="text-xs text-muted-foreground">
              When provided, these addresses replace the registered owners for
              this notification only. Use this when the owners are unreachable.
            </p>
          </div>

          {/* Grace period */}
          <div className="space-y-2">
            <Label htmlFor="grace" className="text-sm">
              Grace period (days)
            </Label>
            <Input
              id="grace"
              type="number"
              min="1"
              max="365"
              value={gracePeriodDays}
              onChange={(e) => setGracePeriodDays(e.target.value)}
              className="text-sm"
              disabled={isSubmitting}
            />
            <p className="text-xs text-muted-foreground">
              Shown in the notification email.
            </p>
          </div>
        </div>

        <div className="flex gap-2 justify-end pt-4">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <DisabledReason reason={configHold}>
            <Button
              onClick={handleSubmit}
              disabled={
                isSubmitting ||
                configHold !== null ||
                (mailEnabledOwners.length === 0 && !recipientOverride)
              }
              className={mode === "delete" ? "bg-red-600 hover:bg-red-700" : ""}
            >
              {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {mode === "delete" ? "Delete & Notify" : "Disable & Notify"}
            </Button>
          </DisabledReason>
        </div>
      </DialogContent>
    </Dialog>
  );
}
