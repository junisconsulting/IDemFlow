import { useState } from "react";
import { useMsal } from "@azure/msal-react";
import { toast } from "sonner";
import { AlertCircle, Check, Loader2, X } from "lucide-react";

import { LoginButton } from "@/components/auth/LoginButton";
import { PauseBanner } from "@/components/layout/PauseBanner";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { STATUS_UI, formatDay } from "@/components/automations/AppAttestationCampaignTab";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster } from "@/components/ui/sonner";
import { APP_WRITE_SCOPES } from "@/config/authConfig";
import { CLOUDS } from "@/config/clouds";
import { PRODUCT } from "@/config/vendor";
import { homeTenantFallback } from "@/contexts/TenantContext";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import { useInstancePause } from "@/hooks/useInstancePause";
import { postAttestationAnswer, useMyAttestations } from "@/hooks/useMyAttestations";
import { formatDate } from "@/lib/dateUtils";
import { SAVE_PAUSED_SENTENCE } from "@/lib/instancePause";
import { getErrorMessage, isPermissionError } from "@/lib/errors";
import { executeGraphFetch } from "@/lib/graph/executeGraphFetch";
import { useRedirectFailureToast } from "@/lib/redirectFailure";
import { getEntraAppRegistrationUrl } from "@/lib/urls";
import type { AttestationAnswerValue, OwnerAttestationApp } from "@/types/appAttestation";

/** The two answers, in the words of the buttons. */
const ANSWER_LABEL: Record<AttestationAnswerValue, string> = {
  kept: "Still needed",
  "not-needed": "Not needed",
};

/** One app of one campaign — the unit an answer is given for. */
interface AnswerTarget {
  automationId: string;
  app: OwnerAttestationApp;
}

/**
 * The owner page of App Owner Attestation (`/me/apps`, the self-service
 * shell), opened from the campaign mails. Any home-tenant user signed in
 * through IDemFlow Self-Service may open it; it lists only
 * the apps of running campaigns they own and takes one answer per app. "Not
 * needed" deactivates the app at once with the owner's own token; "Still
 * needed" on a deactivated app reactivates it, whoever deactivated it (an
 * owner, or the job after the deadline). No sidebar and no tenant
 * switcher — app owners are usually no IDemFlow admins.
 */
export function AppAttestationPage() {
  useRedirectFailureToast();
  const { instance } = useMsal();
  const account = useHomeAccount();
  const { data, error, refetch } = useMyAttestations();
  // While the backend is paused it refuses every answer, so both buttons are held (spec decision 26).
  const pauseReason = useInstancePause().pausedSince ? SAVE_PAUSED_SENTENCE : null;
  // One answer at a time: it also keeps a click from racing the re-read.
  const [pending, setPending] = useState<{ key: string; answer: AttestationAnswerValue } | null>(null);
  // The "Not needed" question: the app, and its live state in Entra read when
  // the question opened (null while that read runs, false if it fails). The
  // dialog words itself from it, never from the stored status — an owner may
  // have reactivated the app in Entra since the job deactivated it. Kept while
  // the dialog closes, so its text does not flip during the animation.
  const [confirm, setConfirm] = useState<{ target: AnswerTarget; disabledNow: boolean | null } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  /**
   * A Graph session bound to the HOME tenant through this shell's own MSAL
   * client (IDemFlow Self-Service): the campaign covers the home tenant's
   * apps only, and the self-service shell has no TenantProvider.
   */
  function homeSession() {
    return { tenant: homeTenantFallback(), instance, account: account ?? null, graphBaseUrl: CLOUDS.global.graphBaseUrl, graphBetaUrl: CLOUDS.global.graphBetaUrl, isHome: true };
  }

  /**
   * Open the "Not needed" question and read the app's real state for its
   * wording only. The answer itself always deactivates (an idempotent
   * PATCH), so a failed or stale read can at worst word the dialog wrong,
   * never record "not needed" for an app that is still active.
   */
  function askNotNeeded(target: AnswerTarget) {
    setConfirm({ target, disabledNow: null });
    setConfirmOpen(true);
    executeGraphFetch(homeSession(), `/applications/${encodeURIComponent(target.app.id)}?$select=id,isDisabled`, {
      scopes: APP_WRITE_SCOPES,
    })
      .then((res) => res.json() as Promise<{ isDisabled?: boolean | null }>)
      .then(
        ({ isDisabled }) => setConfirm((c) => (c?.target === target ? { ...c, disabledNow: isDisabled === true } : c)),
        // On a failed read the "Deactivate" wording is right for what the answer does
        () => setConfirm((c) => (c?.target === target ? { ...c, disabledNow: false } : c)),
      );
  }

  /**
   * Give one answer. The app's state in Entra is changed first where the
   * answer needs it, because the backend accepts "not needed" only for a
   * deactivated app and "still needed" only for an active one. "Still needed"
   * reads the app's real state first — another owner may have deactivated it
   * since the page loaded — and reactivates it only then. If the answer then
   * fails to record, the toast says the app changed anyway; clicking again
   * repeats the (idempotent) change and the post.
   */
  async function submit({ automationId, app }: AnswerTarget, answer: AttestationAnswerValue) {
    setPending({ key: `${automationId}:${app.id}`, answer });
    const session = homeSession();
    const appPath = `/applications/${encodeURIComponent(app.id)}`;
    // The isDisabled value to write, or null when the app is already as the answer needs it.
    let isDisabled: boolean | null = answer === "not-needed" ? true : null;
    let stateChanged = false;
    const changed = () => (isDisabled ? "deactivated" : "reactivated");
    try {
      if (answer === "kept") {
        const res = await executeGraphFetch(session, `${appPath}?$select=id,isDisabled`, { scopes: APP_WRITE_SCOPES });
        if (((await res.json()) as { isDisabled?: boolean | null }).isDisabled === true) isDisabled = false;
      }
      if (isDisabled !== null) {
        await executeGraphFetch(session, appPath, {
          method: "PATCH",
          scopes: APP_WRITE_SCOPES,
          body: JSON.stringify({ isDisabled }),
        });
        stateChanged = true;
      }
      await postAttestationAnswer({ automationId, appObjectId: app.id, answer }, stateChanged);
      toast.success(
        answer === "kept"
          ? `"${app.displayName}" is marked as still needed.`
          : `"${app.displayName}" is deactivated and marked as not needed.`,
      );
      await refetch();
    } catch (err) {
      // A refused change is about this owner's rights on the app, not a PIM role.
      const message = isPermissionError(err)
        ? "Your account is not allowed to change this app registration. Ask your identity team."
        : getErrorMessage(err);
      toast.error(
        stateChanged
          ? `"${app.displayName}" was ${changed()} in Microsoft Entra, but your answer was not recorded: ${message} Click "${ANSWER_LABEL[answer]}" again to record it.`
          : isDisabled !== null
            ? `"${app.displayName}" could not be ${changed()}: ${message}`
            : message,
      );
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-4 sm:px-6">
          <img src={PRODUCT.logoFull} alt={PRODUCT.name} className="h-8 w-auto object-contain" />
          <div className="flex items-center gap-4">
            {account && (
              <span className="hidden text-sm text-muted-foreground sm:inline">{account.name ?? account.username}</span>
            )}
            <LoginButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">Your app registrations</h1>
          <p className="text-sm text-muted-foreground">
            Tell us for each app whether it is still needed. "Not needed" deactivates it in Microsoft Entra right away.
          </p>
        </div>

        <PauseBanner />

        {error && (
          <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-6 dark:border-red-800 dark:bg-red-900/20">
            <p className="flex items-center gap-2 font-semibold text-red-900 dark:text-red-200">
              <AlertCircle className="h-4 w-4" />
              Failed to load your app registrations
            </p>
            <p className="text-sm text-red-800 dark:text-red-300">{error.message}</p>
          </div>
        )}

        {!data && !error && (
          <div className="space-y-3" aria-busy="true">
            <span className="sr-only">Loading your app registrations…</span>
            <Skeleton className="h-4 w-64" />
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        )}

        {data && data.campaigns.length === 0 && (
          <div className="rounded-lg border border-dashed p-12 text-center">
            <p className="font-medium">No open attestation</p>
            <p className="mt-1 text-sm text-muted-foreground">
              None of the app registrations you own is waiting for your answer right now.
            </p>
          </div>
        )}

        {data?.campaigns.map((campaign) => (
          <section key={campaign.automationId} className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Answer by <span className="font-medium text-foreground">{formatDay(campaign.deadlineOn)}</span>
              {campaign.deactivationOn && (
                <>
                  {" · "}Apps nobody confirms are deactivated on{" "}
                  <span className="font-medium text-foreground">{formatDay(campaign.deactivationOn)}</span>
                </>
              )}
              {campaign.paused && <>{" · "}No app is deactivated automatically for now.</>}
            </p>

            {campaign.apps.map((app) => {
              const key = `${campaign.automationId}:${app.id}`;
              const ui = STATUS_UI[app.status];
              const current = app.answer?.value;
              return (
                <Card key={app.id}>
                  <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={getEntraAppRegistrationUrl(app.appId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-primary hover:underline"
                        >
                          {app.displayName}
                        </a>
                        <Badge className={`${ui.badge} text-xs`}>{ui.label}</Badge>
                      </div>
                      <p className="font-mono text-xs text-muted-foreground">{app.appId}</p>
                      {app.multiTenant && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          Multi-tenant: deactivating affects every tenant
                        </p>
                      )}
                      {app.answer && (
                        <p className="text-xs text-muted-foreground">
                          {ANSWER_LABEL[app.answer.value]} — {app.answer.byName}, {formatDate(app.answer.at)}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <DisabledReason reason={pauseReason}>
                        <Button
                          size="sm"
                          variant={current === "kept" ? "default" : "outline"}
                          aria-pressed={current === "kept"}
                          disabled={pending !== null || current === "kept" || pauseReason !== null}
                          onClick={() => void submit({ automationId: campaign.automationId, app }, "kept")}
                        >
                          {pending?.key === key && pending.answer === "kept" ? <Loader2 className="animate-spin" /> : <Check />}
                          Still needed
                        </Button>
                      </DisabledReason>
                      <DisabledReason reason={pauseReason}>
                        <Button
                          size="sm"
                          variant={current === "not-needed" ? "destructive" : "outline"}
                          aria-pressed={current === "not-needed"}
                          disabled={pending !== null || current === "not-needed" || pauseReason !== null}
                          onClick={() => askNotNeeded({ automationId: campaign.automationId, app })}
                        >
                          {pending?.key === key && pending.answer === "not-needed" ? <Loader2 className="animate-spin" /> : <X />}
                          Not needed
                        </Button>
                      </DisabledReason>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </section>
        ))}
      </main>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            {confirm?.disabledNow === null ? (
              // Until the live state is read, neither wording: one of them would be wrong for ~0.1 s
              <>
                <AlertDialogTitle>"{confirm.target.app.displayName}" is not needed</AlertDialogTitle>
                <AlertDialogDescription className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Checking the app's state in Microsoft Entra…
                </AlertDialogDescription>
              </>
            ) : confirm?.disabledNow ? (
              <>
                <AlertDialogTitle>Mark "{confirm.target.app.displayName}" as not needed?</AlertDialogTitle>
                <AlertDialogDescription>
                  This app is already deactivated. Your answer "Not needed" keeps it that way and records that it is
                  no longer needed. Any owner can still reactivate it in Microsoft Entra.
                </AlertDialogDescription>
              </>
            ) : (
              <>
                <AlertDialogTitle>Deactivate "{confirm?.target.app.displayName}"?</AlertDialogTitle>
                <AlertDialogDescription>
                  Your answer "Not needed" deactivates this app in Microsoft Entra now. Any owner can reactivate it in
                  Microsoft Entra.
                </AlertDialogDescription>
              </>
            )}
          </AlertDialogHeader>
          {confirm?.target.app.multiTenant && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Multi-tenant: while it is deactivated, this app stops working in every tenant that uses it.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm?.disabledNow ? "default" : "destructive"}
              disabled={confirm?.disabledNow === null}
              onClick={() => {
                if (confirm) void submit(confirm.target, "not-needed");
              }}
            >
              {confirm?.disabledNow ? "Mark as not needed" : "Deactivate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Toaster richColors closeButton />
    </div>
  );
}
