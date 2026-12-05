import { useCallback } from "react";
import {
  useLifecycleNotification,
  type LifecycleNotificationResponse,
} from "@/hooks/useLifecycleNotification";
import type { CloudUser } from "@/types/cloudUser";
import { getEffectiveLastSignIn } from "@/lib/dateUtils";

/**
 * A single recipient of a user lifecycle notification — always the affected
 * account's manager or sponsor (the people responsible for the account),
 * never the account holder itself.
 */
export interface UserNotificationRecipient {
  id: string;
  displayName: string;
  userPrincipalName: string;
  /** May be absent — the backend falls back to the UPN as the mail address. */
  mail?: string | null;
}

export interface SendUserLifecycleNotificationInput {
  /** "disable" uses the user-disabled template, "delete" the user-deleted one. */
  actionType: "disable" | "delete";
  /** The affected account — the backend maps its fields to template variables. */
  user: CloudUser;
  /** Manager and/or sponsor — usually one, occasionally both. */
  recipients: UserNotificationRecipient[];
  /** Optional admin-supplied override for accounts with no manager and no sponsor. */
  recipientOverride?: string[];
  /** Grace period shown in the mail. "disable" = days until deletion;
   *  "delete" = soft-delete recovery window (default 30 in Entra ID). */
  gracePeriodDays: number;
}

/**
 * Send a user lifecycle notification (after a manual disable/delete) —
 * a thin payload mapper over the shared useLifecycleNotification core.
 */
export function useUserLifecycleNotification() {
  const { postLifecycleNotification } = useLifecycleNotification();

  const sendUserLifecycleNotification = useCallback(
    (
      input: SendUserLifecycleNotificationInput
    ): Promise<LifecycleNotificationResponse> =>
      postLifecycleNotification("/api/users/notify-lifecycle", {
        actionType: input.actionType,
        user: {
          id: input.user.id,
          displayName: input.user.displayName,
          userPrincipalName: input.user.userPrincipalName,
          jobTitle: input.user.jobTitle,
          department: input.user.department,
          // Flatten the sign-in summary to the effective last sign-in so
          // the backend receives exactly the field buildUserVariables reads;
          // an unread one is flagged, so the mail never says "Never" for it.
          lastSignInDateTime: getEffectiveLastSignIn(input.user.signInActivity),
          lastSignInUnknown: input.user.signInActivity === undefined,
        },
        recipients: input.recipients,
        recipientOverride: input.recipientOverride,
        gracePeriodDays: input.gracePeriodDays,
      }),
    [postLifecycleNotification]
  );

  return { sendUserLifecycleNotification };
}
