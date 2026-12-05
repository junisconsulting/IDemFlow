import { useCallback } from "react";
import {
  useLifecycleNotification,
  type LifecycleNotificationResponse,
} from "@/hooks/useLifecycleNotification";
import type { EnrichedGroup } from "@/hooks/useGroups";
import type { GroupOwner } from "@/types/group";

export interface SendGroupLifecycleNotificationInput {
  /** Delete only — a group has no enabled state to disable */
  actionType: "delete";
  group: EnrichedGroup;
  owners: GroupOwner[];
  recipientOverride?: string[];
  gracePeriodDays: number;
}

/**
 * Send a group lifecycle notification after a manual delete — a thin payload
 * mapper over the shared useLifecycleNotification core, which owns the token
 * forwarding, override-name resolution and error mapping.
 */
export function useGroupLifecycleNotification() {
  const { postLifecycleNotification } = useLifecycleNotification();

  const sendGroupLifecycleNotification = useCallback(
    (
      input: SendGroupLifecycleNotificationInput
    ): Promise<LifecycleNotificationResponse> =>
      postLifecycleNotification("/api/groups/notify-lifecycle", {
        actionType: input.actionType,
        group: {
          id: input.group.id,
          displayName: input.group.displayName,
          description: input.group.description,
          category: input.group.category,
          // May be null (enrichment failed or past the cap) — the backend
          // renders that as "unknown" rather than inventing a zero.
          memberCount: input.group.memberCount ?? null,
        },
        owners: input.owners,
        recipientOverride: input.recipientOverride,
        gracePeriodDays: input.gracePeriodDays,
      }),
    [postLifecycleNotification]
  );

  return { sendGroupLifecycleNotification };
}
