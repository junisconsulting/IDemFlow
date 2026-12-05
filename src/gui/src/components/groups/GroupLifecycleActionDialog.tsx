/**
 * Delete a group and notify its owners.
 *
 * Delete-only: a group has no enabled state, so unlike the device/user/app
 * dialogs there is no mode switch.
 *
 * The one structural difference from its siblings: owners are read HERE, on
 * open, instead of being taken from the row. The Groups list fills owners in
 * through background enrichment, so `group.owners` may still be pending, may
 * have failed, or may never arrive at all for groups past
 * ENRICHMENT_MAX_GROUPS — none of which the row can distinguish from "no
 * owners". Reading fresh also satisfies the project rule that navigation
 * properties are read BEFORE the mutation that deletes their parent.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertCircle, Loader2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { fetchGroupOwners } from "@/hooks/useGroups";
import { useGroupLifecycleNotification } from "@/hooks/useGroupLifecycleNotification";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { getErrorMessage } from "@/lib/errors";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import { GROUP_DELETE_CONSEQUENCE } from "@/components/groups/DeleteGroupDialog";
import type { EnrichedGroup } from "@/hooks/useGroups";
import type { GroupOwner } from "@/types/group";

interface GroupLifecycleActionDialogProps {
  /** Null closes the dialog */
  group: EnrichedGroup | null;
  onOpenChange: (open: boolean) => void;
  /** Performs the Graph delete. Runs before the notification. */
  onAction: (group: EnrichedGroup) => Promise<void>;
  onCompleted?: () => void;
}

export function GroupLifecycleActionDialog({
  group,
  onOpenChange,
  onAction,
  onCompleted,
}: GroupLifecycleActionDialogProps) {
  const graphFetch = useGraphFetch();
  const { sendGroupLifecycleNotification } = useGroupLifecycleNotification();
  // Hold until backendAuthMode (the notify send path) is read, before the Graph action runs.
  const { configHold } = useSettings();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [gracePeriodDays, setGracePeriodDays] = useState("30");
  const [recipientOverride, setRecipientOverride] = useState("");

  // Owners read on open — see the module comment for why not from the row.
  const [owners, setOwners] = useState<GroupOwner[] | null>(null);
  const [ownersError, setOwnersError] = useState<string | null>(null);

  const groupId = group?.id ?? null;
  useEffect(() => {
    if (!groupId) return;
    let cancelled = false;
    setOwners(null);
    setOwnersError(null);
    // Reset the form too, so a previous group's override cannot leak
    setRecipientOverride("");
    setGracePeriodDays("30");
    fetchGroupOwners(graphFetch, groupId)
      .then((result) => {
        if (!cancelled) setOwners(result);
      })
      .catch((err) => {
        // An unreadable owner list must not read as "this group has none" —
        // that would send the admin into a delete believing nobody is affected.
        if (!cancelled) setOwnersError(getErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [groupId, graphFetch]);

  // The backend addresses recipients as `mail || userPrincipalName`, so an
  // owner with neither (typically a service principal) cannot be reached.
  const notifiable = (owners ?? []).filter((o) => o.mail || o.userPrincipalName);
  const unreachable = (owners ?? []).filter(
    (o) => !o.mail && !o.userPrincipalName
  );

  const handleSubmit = useCallback(async () => {
    if (!group) return;

    setIsSubmitting(true);
    try {
      // 1. Graph delete first — same ordering as the sibling dialogs.
      await onAction(group);

      const overrideRecipients = recipientOverride
        .split(/[,;\s]+/)
        .map((r) => r.trim())
        .filter(Boolean);

      if (overrideRecipients.length === 0 && notifiable.length === 0) {
        // The delete has ALREADY gone through at this point. Leaving the
        // dialog open would strand the admin on a deleted group — a second
        // click then 404s — and the list would never refresh.
        toast.warning(
          "Group deleted, but no recipients were available to notify."
        );
        onOpenChange(false);
        onCompleted?.();
        return;
      }

      try {
        const response = await sendGroupLifecycleNotification({
          actionType: "delete",
          group,
          owners: notifiable,
          recipientOverride:
            overrideRecipients.length > 0 ? overrideRecipients : undefined,
          gracePeriodDays: Math.max(
            1,
            Math.min(365, parseInt(gracePeriodDays) || 30)
          ),
        });

        if (response.totalFailed > 0) {
          toast.warning(
            `Sent to ${response.totalSent}/${response.totalSent + response.totalFailed} recipients`
          );
        } else {
          toast.success(
            `Deleted group and notified ${response.totalSent} owner(s)`
          );
        }
      } catch (notifErr) {
        // The delete already happened and is not rolled back — say so plainly
        // rather than reporting the whole action as failed.
        toast.error(
          `Group deleted but notification failed: ${getErrorMessage(notifErr)}`
        );
      }

      onOpenChange(false);
      onCompleted?.();
    } catch (err) {
      toast.error(`Failed to delete group: ${getErrorMessage(err)}`);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    group,
    onAction,
    notifiable,
    recipientOverride,
    gracePeriodDays,
    sendGroupLifecycleNotification,
    onOpenChange,
    onCompleted,
  ]);

  if (!group) return null;

  const tier = group.parsed.tier;
  const isLoadingOwners = owners === null && ownersError === null;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Delete &amp; notify owners</DialogTitle>
          <DialogDescription>
            Notify the group's owners about this deletion.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-lg bg-muted p-3">
            <div className="flex items-center gap-2">
              <p className="font-mono text-sm break-all">{group.displayName}</p>
              {tier && (
                <Badge className={`${TIER_BADGE[tier]} shrink-0 text-xs`}>
                  {TIER_LABEL_SHORT[tier]}
                </Badge>
              )}
            </div>
            {typeof group.memberCount === "number" && (
              <p className="mt-1 text-xs text-muted-foreground">
                {group.memberCount} member
                {group.memberCount === 1 ? "" : "s"}
              </p>
            )}
          </div>

          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertDescription className="text-sm">
              {GROUP_DELETE_CONSEQUENCE} Owners will be notified.
            </AlertDescription>
          </Alert>

          <div className="space-y-2">
            <Label className="text-sm font-semibold">Recipients</Label>
            {isLoadingOwners && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading owners…
              </p>
            )}
            {ownersError && (
              <p className="text-sm font-medium text-amber-600">
                Could not read the owners: {ownersError}. Enter recipients below
                to notify anyone.
              </p>
            )}
            {owners !== null && notifiable.length > 0 && (
              <div className="space-y-2">
                {notifiable.map((owner) => (
                  <div key={owner.id} className="flex items-start gap-2">
                    <Checkbox checked disabled className="mt-1" />
                    <div className="flex-1">
                      <p className="text-sm font-medium">{owner.displayName}</p>
                      <p className="text-xs text-muted-foreground">
                        {owner.mail || owner.userPrincipalName}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {owners !== null && notifiable.length === 0 && (
              <p className="text-sm font-medium text-amber-600">
                This group has no owner with a mail address.
              </p>
            )}
            {/* Named rather than dropped: an admin who sees "2 owners" on the
                row must not be shown one recipient with no explanation. */}
            {unreachable.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {unreachable.length} owner
                {unreachable.length === 1 ? "" : "s"} cannot be notified (no
                mail address — typically a service principal):{" "}
                {unreachable.map((o) => o.displayName).join(", ")}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="group-override" className="text-sm">
              Recipients instead of the owners (comma/semicolon/space separated)
            </Label>
            <Input
              id="group-override"
              placeholder="user@example.com; another@example.com"
              value={recipientOverride}
              onChange={(e) => setRecipientOverride(e.target.value)}
              className="text-sm"
              disabled={isSubmitting}
            />
            <p className="text-xs text-muted-foreground">
              When provided, these addresses replace the owners for this
              notification only. Use this when the owners are unreachable.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="group-grace" className="text-sm">
              Grace period (days)
            </Label>
            <Input
              id="group-grace"
              type="number"
              min="1"
              max="365"
              value={gracePeriodDays}
              onChange={(e) => setGracePeriodDays(e.target.value)}
              className="text-sm"
              disabled={isSubmitting}
            />
            <p className="text-xs text-muted-foreground">
              Shown in the notification email. Entra's own recycle-bin window is
              30 days.
            </p>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-4">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <DisabledReason reason={configHold}>
            <Button
              variant="destructive"
              onClick={handleSubmit}
              // Deleting without notifying anybody is what the plain Delete
              // action is for — this one requires a reachable recipient.
              disabled={
                isSubmitting ||
                isLoadingOwners ||
                configHold !== null ||
                (notifiable.length === 0 && !recipientOverride.trim())
              }
            >
              {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete &amp; notify
            </Button>
          </DisabledReason>
        </div>
      </DialogContent>
    </Dialog>
  );
}
