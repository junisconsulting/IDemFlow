import { useState, useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useAccountDomain } from "@/hooks/useTenantDomain";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { getErrorMessage } from "@/lib/errors";
import { ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT } from "@/lib/upn";
import { MAIL_SEND_SCOPES } from "@/config/authConfig";
import { useSettings } from "@/contexts/SettingsContext";
import { createAdminAccount } from "@/lib/adminAccounts/createAdminAccount";
import type {
  CreateAdminAccountPayload,
  CreateAdminAccountResult,
} from "@/types/adminAccountUser";

/**
 * Hook for creating a single admin account, with React state for the form
 * (spinner, error, per-step progress label). The actual Graph orchestration
 * lives in `createAdminAccount` so the bulk-import flow reuses the exact same
 * steps and TAP/replication handling — this hook is just the single-form
 * wrapper around it.
 *
 * The UPN suffix is the FIRST entry of
 * `settings.namingConventions.adminAccount.suffixes` — additional suffixes are
 * kept for detection only (covering legacy accounts that predate the current
 * convention).
 */
export function useCreateAdminAccountUser() {
  const graphFetch = useGraphFetch();
  const accountDomain = useAccountDomain("adminAccount");
  const acquireDelegatedToken = useDelegatedToken();
  const { settings, configHold } = useSettings();
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Human-readable label for the current creation step, surfaced in the
  // dialog so the operator sees progress during the (sometimes ~30s) flow
  // instead of a silent spinner that looks hung.
  const [progress, setProgress] = useState<string | null>(null);

  const createUser = useCallback(
    async (
      payload: CreateAdminAccountPayload,
    ): Promise<CreateAdminAccountResult | null> => {
      setIsCreating(true);
      setError(null);
      try {
        // The suffix, prefix, TAP lifetime and send path below are the shipped
        // defaults until the instance's settings are read.
        if (configHold) throw new Error(configHold);
        // Name WHY no domain is usable (unreadable setting or domain list,
        // domain no longer selectable) instead of the core's generic refusal.
        if (accountDomain.error) throw new Error(accountDomain.error);
        return await createAdminAccount(
          {
            graphFetch,
            // Fall back to the shipped default when no suffix is configured,
            // so the created UPN/displayName never embeds the literal
            // "undefined" (matches the form preview and the bulk-create path).
            suffix:
              settings.namingConventions.adminAccount.suffixes[0] ??
              ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT,
            externalPrefix: settings.namingConventions.externalAccount.prefix,
            accountDomain: accountDomain.domain ?? "",
            tapLifetimeMinutes: settings.tapLifetimeMinutes,
            backendAuthMode: settings.backendAuthMode,
            getMailToken: () => acquireDelegatedToken(MAIL_SEND_SCOPES),
            onProgress: setProgress,
          },
          payload,
        );
      } catch (err) {
        setError(getErrorMessage(err));
        return null;
      } finally {
        setIsCreating(false);
        setProgress(null);
      }
    },
    [
      configHold,
      graphFetch,
      accountDomain.domain,
      accountDomain.error,
      acquireDelegatedToken,
      settings.tapLifetimeMinutes,
      settings.backendAuthMode,
      settings.namingConventions.adminAccount.suffixes,
      settings.namingConventions.externalAccount.prefix,
    ],
  );

  return { createUser, isCreating, error, progress };
}
