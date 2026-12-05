/**
 * Delete an enterprise app and mail its owners.
 *
 * Order: the owners are read when the dialog opens (the owners relationship is
 * gone once the service principal is deleted), then the delete runs, then the
 * mail. A failed delete sends nothing; a failed mail after a delete says so.
 * Owners are read here rather than taken from the row, because the row's
 * owner list leaves out owners without a user principal name.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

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
import { DisabledReason } from "@/components/shared/DisabledReason";
import { useSettings } from "@/contexts/SettingsContext";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useLifecycleNotification } from "@/hooks/useLifecycleNotification";
import { readEnterpriseAppOwners, type EnterpriseAppOwner } from "@/hooks/useEnterpriseAppActions";
import { getErrorMessage } from "@/lib/errors";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import { AppIdentity, DeleteConsequences } from "@/components/enterprise/EnterpriseAppActionDialog";
import type { EnterpriseApp } from "@/types/enterpriseApp";

interface EnterpriseAppDeleteNotifyDialogProps {
  /** Null closes the dialog */
  app: EnterpriseApp | null;
  onOpenChange: (open: boolean) => void;
  /** Deletes the service principal; rejects with a plain-language error. */
  onDelete: (app: EnterpriseApp) => Promise<void>;
}

/** Delete & notify owners: owners → delete → mail. */
export function EnterpriseAppDeleteNotifyDialog({ app, onOpenChange, onDelete }: EnterpriseAppDeleteNotifyDialogProps) {
  const graphFetch = useGraphFetch();
  const { postLifecycleNotification } = useLifecycleNotification();
  // The send path follows backendAuthMode — hold before the delete runs.
  const { configHold } = useSettings();
  const [owners, setOwners] = useState<EnterpriseAppOwner[] | null>(null);
  const [ownersError, setOwnersError] = useState<string | null>(null);
  const [substitute, setSubstitute] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const appId = app?.id ?? null;
  useEffect(() => {
    if (!appId) return;
    let cancelled = false;
    setOwners(null);
    setOwnersError(null);
    setSubstitute("");
    readEnterpriseAppOwners(graphFetch, appId).then(
      (result) => !cancelled && setOwners(result),
      // Unreadable is not "no owners": say so and let the admin name a recipient.
      (err) => !cancelled && setOwnersError(getErrorMessage(err))
    );
    return () => {
      cancelled = true;
    };
  }, [appId, graphFetch]);

  if (!app) return null;

  // The backend addresses an owner as `mail || userPrincipalName`.
  const notifiable = (owners ?? []).filter((o) => o.mail || o.userPrincipalName);
  const unreachable = (owners ?? []).filter((o) => !o.mail && !o.userPrincipalName);
  const ownersLoading = owners === null && ownersError === null;
  const needsSubstitute = ownersError !== null || (owners !== null && notifiable.length === 0);
  const substitutes = substitute
    .split(/[,;\s]+/)
    .map((r) => r.trim())
    .filter(Boolean);

  /** Delete first; only a successful delete is mailed about. */
  const handleSubmit = async () => {
    setIsSubmitting(true);
    try {
      // The mail route is Admin-only, and the UI's admin check lacks the
      // backend's group pin: ask an Admin-only read first, so a refused mail
      // never follows a delete that already happened.
      try {
        const probe = await adminFetch("/api/notification-templates");
        if (!probe.ok) {
          toast.error(`Nothing was deleted — the mail could not be sent: ${await refusalMessage(probe)}`);
          return;
        }
      } catch (err) {
        toast.error(`Nothing was deleted — the backend could not be reached: ${getErrorMessage(err)}`);
        return;
      }
      try {
        await onDelete(app);
      } catch (err) {
        toast.error(`Delete failed — no mail was sent: ${getErrorMessage(err)}`);
        return;
      }
      try {
        const response = await postLifecycleNotification("/api/enterprise-apps/notify-lifecycle", {
          actionType: "delete",
          servicePrincipal: {
            id: app.id,
            appId: app.appId,
            displayName: app.displayName,
            publisherName: app.publisherName ?? undefined,
          },
          owners: notifiable,
          recipientOverride: needsSubstitute ? substitutes : undefined,
          gracePeriodDays: 30,
        });
        if (response.totalFailed === 0) {
          toast.success(`"${app.displayName}" deleted — ${response.totalSent} recipient(s) notified.`);
        } else {
          toast.error(
            `"${app.displayName}" deleted, but the mail failed for ${response.totalFailed} of ${response.totalSent + response.totalFailed} recipient(s): ${response.results.find((r) => !r.success)?.error ?? "unknown reason"}`
          );
        }
      } catch (err) {
        toast.error(`"${app.displayName}" deleted, but the mail could not be sent: ${getErrorMessage(err)}`);
      }
      onOpenChange(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !isSubmitting && onOpenChange(open)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Delete &amp; notify owners?</DialogTitle>
          <DialogDescription>
            Deletes the enterprise app and mails its owners with the "Enterprise App — Deleted" template.
          </DialogDescription>
        </DialogHeader>
        <AppIdentity app={app} />
        <DeleteConsequences app={app} />

        <div className="space-y-2">
          <Label className="text-sm font-semibold">Recipients</Label>
          {ownersLoading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Reading the owners…
            </p>
          )}
          {ownersError && (
            <p className="text-sm font-medium text-amber-600">Could not read the owners: {ownersError}</p>
          )}
          {notifiable.map((o) => (
            <p key={o.id} className="text-sm">
              <span className="font-medium">{o.displayName ?? o.id}</span>{" "}
              <span className="text-muted-foreground">{o.mail || o.userPrincipalName}</span>
            </p>
          ))}
          {owners !== null && notifiable.length === 0 && (
            <p className="text-sm font-medium text-amber-600">This app has no owner with a mail address.</p>
          )}
          {unreachable.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Cannot be notified (no mail address, typically a service principal):{" "}
              {unreachable.map((o) => o.displayName ?? o.id).join(", ")}
            </p>
          )}
          {needsSubstitute && (
            <>
              <Label htmlFor="enterprise-app-substitute" className="text-sm">
                Recipient instead (comma, semicolon or space separated)
              </Label>
              <Input
                id="enterprise-app-substitute"
                placeholder="security@contoso.com"
                value={substitute}
                onChange={(e) => setSubstitute(e.target.value)}
                disabled={isSubmitting}
                autoComplete="off"
              />
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Cancel
          </Button>
          <DisabledReason reason={configHold}>
            <Button
              variant="destructive"
              onClick={handleSubmit}
              disabled={isSubmitting || ownersLoading || configHold !== null || (needsSubstitute && substitutes.length === 0)}
            >
              {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete &amp; notify
            </Button>
          </DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
