import { useCallback } from "react";
import {
  useLifecycleNotification,
  type LifecycleNotificationResponse,
} from "@/hooks/useLifecycleNotification";
import type { Device, DeviceRegisteredOwner } from "@/types/device";

export interface SendDeviceLifecycleNotificationInput {
  actionType: "disable" | "delete";
  device: Device;
  owners: DeviceRegisteredOwner[];
  recipientOverride?: string[];
  gracePeriodDays: number;
}

/**
 * Send a device lifecycle notification (after a manual disable/delete) —
 * a thin payload mapper over the shared useLifecycleNotification core.
 */
export function useDeviceLifecycleNotification() {
  const { postLifecycleNotification } = useLifecycleNotification();

  const sendDeviceLifecycleNotification = useCallback(
    (
      input: SendDeviceLifecycleNotificationInput
    ): Promise<LifecycleNotificationResponse> =>
      postLifecycleNotification("/api/devices/notify-lifecycle", {
        actionType: input.actionType,
        device: {
          id: input.device.id,
          deviceId: input.device.deviceId,
          displayName: input.device.displayName,
          operatingSystem: input.device.operatingSystem,
          approximateLastSignInDateTime:
            input.device.approximateLastSignInDateTime,
        },
        owners: input.owners,
        recipientOverride: input.recipientOverride,
        gracePeriodDays: input.gracePeriodDays,
      }),
    [postLifecycleNotification]
  );

  return { sendDeviceLifecycleNotification };
}
