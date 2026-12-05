import { useGraphFetch } from "@/hooks/useGraphFetch";
import { DEVICE_WRITE_SCOPES } from "@/config/authConfig";
import type { Device, DeviceStatus } from "@/types/device";

export function useDeviceActions(updateDeviceStatus: (id: string, next: DeviceStatus) => DeviceStatus | null) {
  const graphFetch = useGraphFetch();

  /**
   * Flip the row to its expected status before the Graph call, and put the
   * previous status back if Graph refuses. Every action below shares this
   * contract: a failed mutation must never leave the table showing a state
   * the tenant does not actually have.
   */
  const withRollback = async (
    device: Device,
    optimistic: DeviceStatus,
    call: () => Promise<unknown>,
  ): Promise<void> => {
    const previous = updateDeviceStatus(device.id, optimistic);
    try {
      await call();
    } catch (err) {
      if (previous !== null) updateDeviceStatus(device.id, previous);
      throw err;
    }
  };

  /** Enable or disable a device by flipping its `accountEnabled` flag. */
  const setDeviceEnabled = (device: Device, enabled: boolean): Promise<void> =>
    withRollback(device, enabled ? "enabled" : "disabled", () =>
      graphFetch(`/devices/${device.id}`, {
        method: "PATCH",
        body: JSON.stringify({ accountEnabled: enabled }),
        scopes: DEVICE_WRITE_SCOPES,
      }),
    );

  const performDelete = (device: Device): Promise<void> =>
    withRollback(device, "deleted", () =>
      graphFetch(`/devices/${device.id}`, {
        method: "DELETE",
        scopes: DEVICE_WRITE_SCOPES,
      }),
    );

  /**
   * Restore a soft-deleted device from the directory recycle bin.
   *
   * `id` is the same object ID the device had before deletion — Graph
   * reinstates the object in place, including its BitLocker recovery keys and
   * LAPS passwords. Beta endpoint so the restore targets the same recycle bin
   * the row was read from (see useDevices).
   *
   * Common failure modes (surfaced as a toast by the caller):
   *  - Window expired (>30 days): the object is hard-purged, Graph returns 404.
   *  - Missing role: only Cloud Device Administrator, Intune Administrator and
   *    Global Administrator may restore — the Device.ReadWrite.All scope alone
   *    is not enough and a missing role surfaces as 403.
   *
   * `isCompliant` stays false after the restore until the device checks back
   * in with its MDM, which is expected and not a drift finding.
   */
  const performRestore = (device: Device): Promise<void> =>
    withRollback(device, "enabled", () =>
      graphFetch(
        `https://graph.microsoft.com/beta/directory/deletedItems/${device.id}/restore`,
        {
          method: "POST",
          scopes: DEVICE_WRITE_SCOPES,
        },
      ),
    );

  return { setDeviceEnabled, performDelete, performRestore };
}
