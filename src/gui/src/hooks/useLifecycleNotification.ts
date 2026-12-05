import { useCallback } from "react";
import { useSettings } from "@/contexts/SettingsContext";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { MAIL_SEND_SCOPES, RECIPIENT_LOOKUP_SCOPES } from "@/config/authConfig";
import { adminFetch } from "@/lib/adminApi";
import type { GraphFetchFn } from "@/lib/graphHelpers";

/**
 * A hand-typed override recipient. `displayName` is present only when the
 * address matched a directory user — the backend falls back to a generic
 * role label ("Device stakeholder") for the rest.
 */
interface OverrideRecipient {
  mail: string;
  displayName?: string;
}

/**
 * Look up the directory display name behind each hand-typed address.
 *
 * The override field takes free text, so the backend only ever receives an
 * address and cannot greet anyone by name. Resolving here — in the SPA,
 * where the signed-in admin's own delegated session carries User.Read.All —
 * works in every backend auth mode: in delegated mode the backend holds
 * nothing but a Mail.Send token, and in app-only mode a directory read
 * would need its own consented permission.
 *
 * Best-effort by design: an external address, a shared mailbox or a missing
 * permission simply yields no name, and that recipient keeps the generic
 * label. A failed lookup must never block the notification.
 */
async function resolveRecipientNames(
  graphFetch: GraphFetchFn,
  addresses: string[]
): Promise<OverrideRecipient[]> {
  return Promise.all(
    addresses.map(async (mail): Promise<OverrideRecipient> => {
      // OData escapes a single quote by doubling it; percent-encoding after
      // that keeps addresses with "+" or other reserved characters intact.
      const literal = encodeURIComponent(mail.replace(/'/g, "''"));
      try {
        const response = await graphFetch(
          `/users?$filter=mail eq '${literal}' or userPrincipalName eq '${literal}'&$select=displayName&$top=1`,
          { scopes: RECIPIENT_LOOKUP_SCOPES }
        );
        const data: { value?: { displayName?: string }[] } = await response.json();
        return { mail, displayName: data.value?.[0]?.displayName };
      } catch {
        return { mail };
      }
    })
  );
}

/**
 * One per-recipient row returned by the notify-lifecycle endpoints so the
 * dialogs can show a granular "sent / failed" breakdown in the success toast.
 */
export interface LifecycleNotificationResult {
  recipient: string;
  ownerName: string;
  success: boolean;
  error?: string;
}

export interface LifecycleNotificationResponse {
  results: LifecycleNotificationResult[];
  totalSent: number;
  totalFailed: number;
  templateKey: string;
}

/**
 * Shared POST core for the three notify-lifecycle backend routes
 * (users, apps, devices) — the frontend counterpart of the backend's
 * lifecycleNotifyHandler descriptors. Handles the delegated-token
 * forwarding and error mapping once; the per-entity hooks only map
 * their domain object to the endpoint's payload.
 *
 * In delegated auth mode the backend has no credentials of its own and
 * needs the signed-in admin's Mail.Send token forwarded on the
 * Authorization header. In any other mode the backend uses its
 * configured app registration / managed identity.
 */
export function useLifecycleNotification() {
  const { settings, configHold } = useSettings();
  const acquireDelegatedToken = useDelegatedToken();
  const graphFetch = useGraphFetch();

  const postLifecycleNotification = useCallback(
    async (
      endpoint: string,
      body: Record<string, unknown>
    ): Promise<LifecycleNotificationResponse> => {
      // The send path below follows backendAuthMode, the shipped "none" until
      // the instance's settings are read.
      if (configHold) throw new Error(configHold);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      // Enrich hand-typed override addresses with their directory name so
      // the greeting names the actual recipient.
      const override = body.recipientOverride;
      const payload =
        Array.isArray(override) && override.length > 0
          ? {
              ...body,
              recipientOverride: await resolveRecipientNames(
                graphFetch,
                override as string[]
              ),
            }
          : body;

      if (settings.backendAuthMode === "delegated") {
        const token = await acquireDelegatedToken(MAIL_SEND_SCOPES);
        headers.Authorization = `Bearer ${token}`;
      }

      // adminFetch, not fetch: these routes are gated by requireIdemflowAdmin,
      // because in app-registration / managed-identity mode they send mail
      // with the INSTANCE's credentials rather than the caller's token — so
      // reaching the port would buy more than the caller's own Entra rights.
      // That is the gating test in CLAUDE.md, and it is why the delegated
      // Mail.Send token below is NOT sufficient proof on its own.
      const response = await adminFetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(
          err.error ||
            `Notification endpoint returned ${response.status} ${response.statusText}`
        );
      }

      return (await response.json()) as LifecycleNotificationResponse;
    },
    [configHold, settings.backendAuthMode, acquireDelegatedToken, graphFetch]
  );

  return { postLifecycleNotification };
}
