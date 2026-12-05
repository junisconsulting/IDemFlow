import { useCallback } from "react";
import {
  useLifecycleNotification,
  type LifecycleNotificationResponse,
} from "@/hooks/useLifecycleNotification";
import type { AppRegistration, AppOwner } from "@/types/appRegistration";

export interface SendLifecycleNotificationInput {
  /** "disable" uses the existing inactive-apps template,
   *  "delete" uses the new inactive-apps-deleted template. */
  actionType: "disable" | "delete";
  /** Full app object — the backend maps lastActivity → the template variable. */
  app: AppRegistration;
  /** Owners known to the frontend. The backend falls back to UPN if mail is absent. */
  owners: AppOwner[];
  /** Optional admin-supplied override for apps with zero mail-enabled owners. */
  recipientOverride?: string[];
  /** Grace period shown in the "delete" mail: the soft-delete recovery window
   *  (default 30 in Entra ID). The "disable" mail names no deletion, so the
   *  backend ignores it there, but its validation still requires a number. */
  gracePeriodDays: number;
  /** Optional — only included when the original disable was inactivity-based. */
  inactivityThresholdDays?: number;
}

/**
 * Send an app lifecycle notification (after a manual disable/delete) —
 * a thin payload mapper over the shared useLifecycleNotification core,
 * using the same rendering pipeline as the Orphaned App Cleanup automation.
 */
export function useAppLifecycleNotification() {
  const { postLifecycleNotification } = useLifecycleNotification();

  const sendLifecycleNotification = useCallback(
    (
      input: SendLifecycleNotificationInput
    ): Promise<LifecycleNotificationResponse> =>
      postLifecycleNotification("/api/apps/notify-lifecycle", {
        actionType: input.actionType,
        app: {
          id: input.app.id,
          appId: input.app.appId,
          displayName: input.app.displayName,
          createdDateTime: input.app.createdDateTime,
          signInAudience: input.app.signInAudience,
          // Flatten the activity summary to a single ISO string so the
          // backend receives exactly the shape buildInactiveAppVariables
          // expects (its `_lastActivity` field).
          _lastActivity: input.app.lastActivity?.lastActivityDateTime ?? null,
        },
        owners: input.owners,
        recipientOverride: input.recipientOverride,
        gracePeriodDays: input.gracePeriodDays,
        inactivityThresholdDays: input.inactivityThresholdDays,
      }),
    [postLifecycleNotification]
  );

  return { sendLifecycleNotification };
}
