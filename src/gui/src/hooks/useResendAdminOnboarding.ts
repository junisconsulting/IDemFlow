import { useState, useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { getErrorMessage } from "@/lib/errors";
import { MAIL_SEND_SCOPES } from "@/config/authConfig";
import { useSettings } from "@/contexts/SettingsContext";
import { resendAdminOnboarding } from "@/lib/adminAccounts/onboarding";
import type {
  ResendOnboardingPayload,
  ResendOnboardingResult,
} from "@/types/adminAccountUser";

/**
 * Hook for re-sending the onboarding mail of an EXISTING admin account with a
 * freshly issued Temporary Access Pass, with React state for the dialog
 * (spinner, error, per-step progress label). The Graph orchestration lives in
 * `resendAdminOnboarding` — this hook is just the form wrapper around it,
 * mirroring useCreateAdminAccountUser.
 */
export function useResendAdminOnboarding() {
  const graphFetch = useGraphFetch();
  const acquireDelegatedToken = useDelegatedToken();
  const { settings, configHold } = useSettings();
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const resend = useCallback(
    async (
      payload: ResendOnboardingPayload,
    ): Promise<ResendOnboardingResult | null> => {
      setIsResending(true);
      setError(null);
      try {
        // The TAP lifetime and send path are the shipped defaults until the
        // instance's settings are read.
        if (configHold) throw new Error(configHold);
        return await resendAdminOnboarding(
          {
            graphFetch,
            tapLifetimeMinutes: settings.tapLifetimeMinutes,
            backendAuthMode: settings.backendAuthMode,
            getMailToken: () => acquireDelegatedToken(MAIL_SEND_SCOPES),
            onProgress: setProgress,
          },
          payload,
        );
      } catch (err) {
        // Every step of a re-send is fatal, so this is the only place a
        // failure surfaces — the dialog renders it in its error block.
        setError(getErrorMessage(err));
        return null;
      } finally {
        setIsResending(false);
        setProgress(null);
      }
    },
    [
      configHold,
      graphFetch,
      acquireDelegatedToken,
      settings.tapLifetimeMinutes,
      settings.backendAuthMode,
    ],
  );

  return { resend, isResending, error, progress };
}
