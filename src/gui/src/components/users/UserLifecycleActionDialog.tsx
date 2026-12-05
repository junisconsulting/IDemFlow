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
import { Badge } from "@/components/ui/badge";
import { getErrorMessage } from "@/lib/errors";
import { useUserLifecycleNotification } from "@/hooks/useUserLifecycleNotification";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import type { UserNotificationRecipient } from "@/hooks/useUserLifecycleNotification";
import type { CloudUser } from "@/types/cloudUser";

export type UserLifecycleMode = "disable" | "delete";

/** A resolved recipient annotated with the role it was derived from. */
interface ResolvedRecipient extends UserNotificationRecipient {
  /** Which relationship put this person on the list — shown as a badge. */
  roles: ("Manager" | "Sponsor")[];
}

interface UserLifecycleActionDialogProps {
  /** Null hides the dialog. Non-null opens it for the given user. */
  user: CloudUser | null;
  mode: UserLifecycleMode;
  onOpenChange: (open: boolean) => void;
  /**
   * Performs the actual Graph action (disable or delete) against the user.
   * Resolved before the notification is sent — see ordering rationale in
   * the component body. Rejecting this promise aborts the notification so
   * no mail goes out about a state the tenant never reached.
   */
  onAction: (userId: string) => Promise<void>;
  /** Called after both action + notification attempt complete, so the page can refetch. */
  onCompleted?: () => void;
}

/**
 * Shared confirmation dialog for the two notification-bearing row actions on
 * the Users page:
 *   1. Disable & send notification
 *   2. Delete & send notification
 *
 * Recipients are the people RESPONSIBLE for the account — its manager and/or
 * sponsor. Usually only one of the two is set; when both are set the mail
 * goes to both. A manager who is also the sponsor is de-duplicated.
 *
 * Ordering: the Graph disable/delete runs FIRST, the notification SECOND.
 * The template talks in past tense ("has been disabled/deleted"). If the
 * mail were sent first and the Graph call then failed, the manager/sponsor
 * would be told about a state that never happened — worse than no mail. If
 * the mail fails after a successful action, a prominent toast surfaces the
 * error so the admin can retry or escalate.
 */
export function UserLifecycleActionDialog({
  user,
  mode,
  onOpenChange,
  onAction,
  onCompleted,
}: UserLifecycleActionDialogProps) {
  const { sendUserLifecycleNotification } = useUserLifecycleNotification();
  // Hold until backendAuthMode (the notify send path) is read, before the Graph action runs.
  const { configHold } = useSettings();
  const [gracePeriodDays, setGracePeriodDays] = useState<number>(30);
  const [recipientOverride, setRecipientOverride] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Resolve the manager + sponsor into a de-duplicated recipient list.
  // ManagerInfo carries no mail field, so the userPrincipalName is the
  // mail identifier — the backend applies the same UPN-as-mail fallback.
  const resolvedRecipients = useMemo<ResolvedRecipient[]>(() => {
    if (!user) return [];
    const byUpn = new Map<string, ResolvedRecipient>();
    const add = (
      // A group sponsor has no userPrincipalName and is skipped below.
      person: { id: string; displayName: string; userPrincipalName?: string } | null | undefined,
      role: "Manager" | "Sponsor"
    ) => {
      if (!person?.userPrincipalName) return;
      const key = person.userPrincipalName.toLowerCase();
      const existing = byUpn.get(key);
      if (existing) {
        // Same person fills both roles — annotate, don't duplicate.
        if (!existing.roles.includes(role)) existing.roles.push(role);
        return;
      }
      byUpn.set(key, {
        id: person.id,
        displayName: person.displayName,
        userPrincipalName: person.userPrincipalName,
        roles: [role],
      });
    };
    add(user.manager, "Manager");
    for (const sponsor of user.sponsors ?? []) add(sponsor, "Sponsor");
    return [...byUpn.values()];
  }, [user]);

  const hasNoRecipients = resolvedRecipients.length === 0;
  // Group sponsors carry no UPN and are not mailed — named, so the dialog
  // shows neither "no sponsor" nor a silent drop for them
  const unmailableSponsors = (user?.sponsors ?? []).filter((s) => !s.userPrincipalName);
  // The override field REPLACES the detected recipients, it does not add to them
  const overrideAdvice = hasNoRecipients
    ? "There is no one else to notify: enter at least one recipient below to proceed."
    : "To notify them as well, list every recipient in the override field below — it replaces the detected ones.";

  // Manager and sponsor fill in after the list renders. Until they have, the
  // recipient list is incomplete — or empty, which would read as "no manager
  // or sponsor" — so sending waits for them.
  const relationsPending = user !== null && !user.relationsSettled;
  // Read but not readable: named, so the override field can cover them.
  const unreadRelations = user?.relationsSettled
    ? (["manager", "sponsors"] as const).filter((r) => user[r] === undefined)
    : [];

  const isDelete = mode === "delete";
  const actionLabel = isDelete ? "Delete" : "Disable";
  const actionPastTense = isDelete ? "deleted" : "disabled";
  const Icon = isDelete ? Trash2 : Ban;
  const confirmVariant = isDelete ? "destructive" : ("default" as const);

  const handleSubmit = async () => {
    if (!user) return;
    const overrides = recipientOverride
      .split(/[,;\s]+/)
      .map((e) => e.trim())
      .filter((e) => e.length > 0);

    // Hard guard: no manager, no sponsor AND no override — refuse. The Send
    // button is disabled in this case but a keyboard submit could still
    // reach this branch.
    if (relationsPending) return; // Send is disabled; a keyboard submit lands here
    if (hasNoRecipients && overrides.length === 0) {
      toast.error(
        "No recipients available. Add at least one email address in the override field."
      );
      return;
    }

    setIsSubmitting(true);
    try {
      // ── Step 1: perform the Graph action ─────────────────
      try {
        await onAction(user.id);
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
        const response = await sendUserLifecycleNotification({
          actionType: mode,
          user,
          recipients: resolvedRecipients.map((r) => ({
            id: r.id,
            displayName: r.displayName,
            userPrincipalName: r.userPrincipalName,
            mail: r.mail,
          })),
          recipientOverride: overrides.length > 0 ? overrides : undefined,
          gracePeriodDays,
        });

        if (response.totalFailed === 0) {
          toast.success(
            `"${user.displayName}" ${actionPastTense} — notification sent to ${response.totalSent} recipient${response.totalSent === 1 ? "" : "s"}.`
          );
        } else if (response.totalSent === 0) {
          toast.error(
            `"${user.displayName}" ${actionPastTense}, but notification failed for all ${response.totalFailed} recipients. First error: ${response.results[0]?.error ?? "Unknown"}`
          );
        } else {
          toast.warning(
            `"${user.displayName}" ${actionPastTense} — notification sent to ${response.totalSent}, failed for ${response.totalFailed}.`
          );
        }
      } catch (err) {
        toast.error(
          `"${user.displayName}" ${actionPastTense}, but notification could not be sent: ${getErrorMessage(err)}`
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
      open={user !== null}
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
            {actionLabel} account &amp; send notification
          </DialogTitle>
          <DialogDescription>
            {isDelete
              ? "Delete the account and inform its manager and sponsor using the 'User — Deleted Notifications' template."
              : "Disable the account and inform its manager and sponsor using the 'User — Disabled Notifications' template."}
          </DialogDescription>
        </DialogHeader>

        {user && (
          <div className="space-y-4 py-2">
            {/* User identity */}
            <div className="rounded-md border bg-muted/40 px-4 py-3 text-sm">
              <div className="font-semibold">{user.displayName}</div>
              <div className="mt-1 font-mono text-xs text-muted-foreground break-all">
                {user.userPrincipalName}
              </div>
            </div>

            {/* Recipients */}
            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" />
                Recipients
              </Label>
              {relationsPending && (
                <p className="text-xs text-muted-foreground">
                  Loading the manager and sponsor — the notification can be
                  sent once they are known.
                </p>
              )}
              {unreadRelations.length > 0 && (
                <Alert variant={hasNoRecipients ? "destructive" : "default"}>
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>Could not read the {unreadRelations.join(" and ")}</AlertTitle>
                  <AlertDescription>
                    {unreadRelations.length === 1 && unreadRelations[0] === "manager"
                      ? "It is"
                      : "They are"}{" "}
                    not in the recipient list. {overrideAdvice} Or refresh the
                    page to read them again.
                  </AlertDescription>
                </Alert>
              )}
              {unmailableSponsors.length > 0 && (
                <Alert variant={hasNoRecipients ? "destructive" : "default"}>
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>Group sponsor{unmailableSponsors.length === 1 ? "" : "s"} not mailed</AlertTitle>
                  <AlertDescription>
                    {unmailableSponsors.map((s) => s.displayName).join("; ")} —
                    group sponsors are not mailed. {overrideAdvice}
                  </AlertDescription>
                </Alert>
              )}
              {hasNoRecipients ? (
                relationsPending || unreadRelations.length > 0 || unmailableSponsors.length > 0 ? null : (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>No manager or sponsor</AlertTitle>
                  <AlertDescription>
                    This account has neither a manager nor a sponsor set.
                    Enter at least one fallback recipient below (e.g. an HR
                    or IAM inbox) to proceed.
                  </AlertDescription>
                </Alert>
                )
              ) : (
                <div className="rounded-md border px-3 py-2 text-sm">
                  <div className="text-xs text-muted-foreground">
                    The notification is sent to {resolvedRecipients.length}{" "}
                    recipient{resolvedRecipients.length === 1 ? "" : "s"}:
                  </div>
                  <ul className="mt-1 space-y-1">
                    {resolvedRecipients.map((r) => (
                      <li
                        key={r.id}
                        className="flex flex-wrap items-center gap-1.5 text-sm"
                      >
                        <span className="font-medium">{r.displayName}</span>
                        <span className="text-muted-foreground">
                          &lt;{r.userPrincipalName}&gt;
                        </span>
                        {r.roles.map((role) => (
                          <Badge
                            key={role}
                            variant="outline"
                            className="text-[10px]"
                          >
                            {role}
                          </Badge>
                        ))}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <Label
                htmlFor="recipient-override"
                className="text-xs text-muted-foreground"
              >
                Recipients instead of the manager/sponsor (comma-separated,
                optional)
              </Label>
              <Input
                id="recipient-override"
                type="text"
                placeholder="hr@contoso.com, iam-team@contoso.com"
                value={recipientOverride}
                onChange={(e) => setRecipientOverride(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                When provided, the override list replaces the detected
                manager/sponsor for this notification only. Use this when the
                account has no manager or sponsor, or they are unreachable.
              </p>
            </div>

            <Separator />

            {/* Grace period */}
            <div className="space-y-2">
              <Label htmlFor="grace-period">Grace period (days)</Label>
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
                {isDelete
                  ? "Shown in the mail as the soft-delete recovery window. Entra ID keeps deleted accounts for 30 days before permanent purge."
                  : "Shown in the mail as the time until permanent deletion. The account can be re-enabled during this period."}
              </p>
            </div>

            {/* What happens warning */}
            <Alert>
              <Mail className="h-4 w-4" />
              <AlertTitle>What happens next</AlertTitle>
              <AlertDescription>
                <ol className="mt-1 list-decimal pl-4 text-xs">
                  <li>
                    The account is {actionPastTense} via Microsoft Graph
                    {isDelete
                      ? " (soft-delete, recoverable for 30 days)"
                      : ""}
                    .
                  </li>
                  <li>
                    An email is sent to the manager and sponsor listed above.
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
                relationsPending ||
                configHold !== null ||
                (hasNoRecipients && recipientOverride.trim().length === 0)
              }
            >
              {isSubmitting
                ? `${actionLabel.replace(/e$/, "")}ing…`
                : `${actionLabel} & send notification`}
            </Button>
          </DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
