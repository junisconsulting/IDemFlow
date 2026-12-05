import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Ban, Mail, Trash2, Users } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { getErrorMessage } from "@/lib/errors";
import { useAppLifecycleNotification } from "@/hooks/useAppLifecycleNotification";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import type { AppRegistration } from "@/types/appRegistration";

export type AppLifecycleMode = "disable" | "delete";

interface AppLifecycleActionDialogProps {
  /** Null hides the dialog. Non-null opens it for the given app. */
  app: AppRegistration | null;
  mode: AppLifecycleMode;
  onOpenChange: (open: boolean) => void;
  /**
   * Performs the actual Graph action (disable or delete) against the app.
   * Resolved before the notification is sent — see ordering rationale in
   * the component body. Rejecting this promise aborts the notification so
   * owners don't receive a mail about a state that wasn't actually reached.
   */
  onAction: (app: AppRegistration) => Promise<void>;
  /** Called after both action + notification attempt complete, so the page can refetch. */
  onCompleted?: () => void;
}

/**
 * Shared confirmation dialog for the two new row actions on App Registrations:
 *   1. Disable & send notification
 *   2. Delete & send notification
 *
 * Ordering: the Graph disable/delete runs FIRST, the notification SECOND.
 * Reason: the template talks in past tense ("has been disabled/deleted"). If
 * we sent the mail first and the Graph call then failed, owners would be
 * informed about a state the tenant never actually entered — worse than
 * sending no mail at all. If the mail fails after a successful action, the
 * admin gets a prominent toast with the error so they can retry or escalate.
 */
export function AppLifecycleActionDialog({
  app,
  mode,
  onOpenChange,
  onAction,
  onCompleted,
}: AppLifecycleActionDialogProps) {
  const { sendLifecycleNotification } = useAppLifecycleNotification();
  // Hold until backendAuthMode (the notify send path) is read, before the Graph action runs.
  const { configHold } = useSettings();
  const [gracePeriodDays, setGracePeriodDays] = useState<number>(30);
  const [recipientOverride, setRecipientOverride] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Mail-enabled owners: AppOwner.userPrincipalName is the reliable mail
  // identifier in Entra (mail field is not always populated). We mirror the
  // backend's UPN-fallback logic here so the preview and the send match up.
  // A service-principal owner carries an empty UPN and is left out here.
  const mailEnabledOwners = useMemo(
    () => (app?.owners ?? []).filter((o) => !!o.userPrincipalName),
    [app]
  );
  const hasNoMailEnabledOwners = mailEnabledOwners.length === 0;
  // The mail states when the app was last used; the backend renders a
  // missing value as "Never". Until the activity has loaded, sending would
  // put that false claim in front of the owners.
  const activityPending = app !== null && app.lastActivity === undefined;

  const isDelete = mode === "delete";
  const actionLabel = isDelete ? "Delete" : "Disable";
  const actionPastTense = isDelete ? "deleted" : "disabled";
  const Icon = isDelete ? Trash2 : Ban;
  const confirmVariant = isDelete ? "destructive" : ("default" as const);

  const handleSubmit = async () => {
    if (!app) return;
    const overrides = recipientOverride
      .split(/[,;\s]+/)
      .map((e) => e.trim())
      .filter((e) => e.length > 0);

    // Hard guard: if there are no real owners AND no override, refuse to
    // proceed. The Send button is disabled in this case but a keyboard
    // submit might still reach this branch.
    if (hasNoMailEnabledOwners && overrides.length === 0) {
      toast.error(
        "No recipients available. Add at least one email address in the override field."
      );
      return;
    }
    if (activityPending) return; // Send is disabled; a keyboard submit lands here

    setIsSubmitting(true);
    try {
      // ── Step 1: perform the Graph action ─────────────────
      try {
        await onAction(app);
      } catch (err) {
        toast.error(
          `${actionLabel} failed — notification was not sent: ${getErrorMessage(
            err
          )}`
        );
        return;
      }

      // ── Step 2: send the notification ─────────────────────
      try {
        const response = await sendLifecycleNotification({
          actionType: mode,
          app,
          owners: mailEnabledOwners,
          recipientOverride: overrides.length > 0 ? overrides : undefined,
          gracePeriodDays,
        });

        if (response.totalFailed === 0) {
          toast.success(
            `"${app.displayName}" ${actionPastTense} — notification sent to ${response.totalSent} recipient${response.totalSent === 1 ? "" : "s"}.`
          );
        } else if (response.totalSent === 0) {
          toast.error(
            `"${app.displayName}" ${actionPastTense}, but notification failed for all ${response.totalFailed} recipients. First error: ${response.results[0]?.error ?? "Unknown"}`
          );
        } else {
          toast.warning(
            `"${app.displayName}" ${actionPastTense} — notification sent to ${response.totalSent}, failed for ${response.totalFailed}.`
          );
        }
      } catch (err) {
        toast.error(
          `"${app.displayName}" ${actionPastTense}, but notification could not be sent: ${getErrorMessage(err)}`
        );
      }

      onOpenChange(false);
      onCompleted?.();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open={app !== null}
      onOpenChange={(open) => {
        if (!open) {
          setGracePeriodDays(30);
          setRecipientOverride("");
        }
        onOpenChange(open);
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon className="h-5 w-5" />
            {actionLabel} app &amp; send notification
          </DialogTitle>
          <DialogDescription>
            {isDelete
              ? "Soft-delete the app registration and inform its owners using the 'Inactive App — Deleted Notifications' template."
              : "Disable the app registration and inform its owners using the 'Inactive App Notifications' template."}
          </DialogDescription>
        </DialogHeader>

        {app && (
          <div className="space-y-4 py-2">
            {/* App identity */}
            <div className="rounded-md border bg-muted/40 px-4 py-3 text-sm">
              <div className="font-semibold">{app.displayName}</div>
              <div className="mt-1 font-mono text-xs text-muted-foreground">
                {app.appId}
              </div>
            </div>

            {activityPending && (
              <p className="text-xs text-muted-foreground">
                Sign-in activity has not loaded — the notification states when
                this app was last used, so it can be sent once that is known.
                If it does not arrive, refresh the page.
              </p>
            )}

            {/* Recipients */}
            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" />
                Recipients
              </Label>
              {hasNoMailEnabledOwners ? (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>No mail-enabled owners</AlertTitle>
                  <AlertDescription>
                    This app has no owner with a resolvable mail address.
                    Enter at least one fallback recipient below (e.g. a
                    security or IAM inbox) to proceed.
                  </AlertDescription>
                </Alert>
              ) : (
                <div className="rounded-md border px-3 py-2 text-sm">
                  <div className="text-xs text-muted-foreground">
                    Detected {mailEnabledOwners.length} owner
                    {mailEnabledOwners.length === 1 ? "" : "s"}:
                  </div>
                  <ul className="mt-1 space-y-0.5">
                    {mailEnabledOwners.map((o) => (
                      <li key={o.id} className="text-sm">
                        <span className="font-medium">{o.displayName}</span>{" "}
                        <span className="text-muted-foreground">
                          &lt;{o.userPrincipalName}&gt;
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <Label
                htmlFor="recipient-override"
                className="text-xs text-muted-foreground"
              >
                Recipients instead of the owners (comma-separated, optional)
              </Label>
              <Input
                id="recipient-override"
                type="text"
                placeholder="security@contoso.com, iam-team@contoso.com"
                value={recipientOverride}
                onChange={(e) => setRecipientOverride(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                When provided, the override list replaces the detected owners
                for this notification only. Use this when the app's owners
                are unreachable.
              </p>
            </div>

            {/* Grace period: only the delete mail names one. A manual disable
                records no deletion date, so its mail names none (spec
                cleanup-jobs 12a). */}
            {isDelete && (
              <>
                <Separator />

                <div className="space-y-2">
                  <Label htmlFor="grace-period">
                    Grace period (days)
                  </Label>
                  <Input
                    id="grace-period"
                    type="number"
                    min={0}
                    max={365}
                    value={gracePeriodDays}
                    onChange={(e) =>
                      setGracePeriodDays(Math.max(0, Number(e.target.value) || 0))
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    Shown in the mail as the soft-delete recovery window. Entra ID
                    soft-deletes apps for 30 days before permanent purge.
                  </p>
                </div>
              </>
            )}

            {/* What happens warning */}
            <Alert>
              <Mail className="h-4 w-4" />
              <AlertTitle>What happens next</AlertTitle>
              <AlertDescription>
                <ol className="mt-1 list-decimal pl-4 text-xs">
                  <li>
                    The app is {actionPastTense} via Microsoft Graph
                    {isDelete ? " (soft-delete, recoverable for 30 days)" : ""}.
                  </li>
                  <li>
                    An email using the same template as the Orphaned App
                    Cleanup automation is sent to the recipients above
                    {isDelete
                      ? "."
                      : ", without a deletion date: no job deletes an app disabled here."}
                  </li>
                </ol>
              </AlertDescription>
            </Alert>
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <DisabledReason reason={configHold}>
            <Button
              variant={confirmVariant}
              onClick={handleSubmit}
              disabled={
                isSubmitting ||
                activityPending ||
                configHold !== null ||
                (hasNoMailEnabledOwners && recipientOverride.trim().length === 0)
              }
            >
              {isSubmitting
                ? `${actionLabel}ing…`
                : `${actionLabel} & send notification`}
            </Button>
          </DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
