import { useCallback, useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { DeviceTable } from "@/components/devices/DeviceTable";
import { DeviceLifecycleActionDialog } from "@/components/devices/DeviceLifecycleActionDialog";
import { DataAge } from "@/components/shared/DataAge";
import { useDevices } from "@/hooks/useDevices";
import { useDeviceActions } from "@/hooks/useDeviceActions";
import { getErrorMessage } from "@/lib/errors";
import type { Device } from "@/types/device";

export function DevicesPage() {
  const {
    devices,
    isLoading,
    isRefetching,
    error,
    dataUpdatedAt,
    refetch,
    updateDeviceStatus,
  } = useDevices();
  const { setDeviceEnabled, performDelete, performRestore } =
    useDeviceActions(updateDeviceStatus);

  const [pendingDeviceIds, setPendingDeviceIds] = useState<Set<string>>(new Set());
  const [filteredCount, setFilteredCount] = useState(0);
  const [lifecycleDialogDevice, setLifecycleDialogDevice] = useState<Device | null>(null);
  const [lifecycleDialogMode, setLifecycleDialogMode] = useState<"disable" | "delete">(
    "disable"
  );

  const markPending = useCallback((id: string) => {
    setPendingDeviceIds((prev) => new Set(prev).add(id));
  }, []);

  const clearPending = useCallback((id: string) => {
    setPendingDeviceIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const handleDisable = useCallback(
    async (device: Device) => {
      markPending(device.id);
      try {
        await setDeviceEnabled(device, false);
        toast.success(`Disabled device: ${device.displayName}`);
      } catch (err) {
        // Named, so a bulk run with several failures says which device each is about.
        toast.error(`Could not disable ${device.displayName}`, { description: getErrorMessage(err) });
      } finally {
        clearPending(device.id);
      }
    },
    [markPending, clearPending, setDeviceEnabled]
  );

  const handleEnable = useCallback(
    async (device: Device) => {
      markPending(device.id);
      try {
        await setDeviceEnabled(device, true);
        toast.success(`Enabled device: ${device.displayName}`);
      } catch (err) {
        // Named, so a bulk run with several failures says which device each is about.
        toast.error(`Could not enable ${device.displayName}`, { description: getErrorMessage(err) });
      } finally {
        clearPending(device.id);
      }
    },
    [markPending, clearPending, setDeviceEnabled]
  );

  const handleDelete = useCallback(
    (device: Device, options?: { alreadyConfirmed?: boolean }) => {
      // Entra ID soft-deletes devices (preview): the object moves to the
      // recycle bin and stays restorable for 30 days. Device types without a
      // trust type (VDI, printers, Graph-created objects) are still purged
      // right away, so the prompt and the toast promise recovery only when the
      // device has a trust type.
      //
      // The bulk path prompts once for the whole selection and passes
      // alreadyConfirmed. Prompting again per device is not just noise:
      // browsers offer "prevent this page from creating additional dialogs"
      // after the second one, and every confirm() then returns false, so the
      // rest of the batch is skipped while the toast still reports success.
      if (
        !options?.alreadyConfirmed &&
        !confirm(
          device.trustType
            ? `Delete device "${device.displayName}"? The device is moved to the recycle bin and can be restored for 30 days before it is purged permanently.`
            : `Delete device "${device.displayName}"? The device has no trust type, so it is deleted permanently and cannot be restored.`
        )
      ) {
        return;
      }
      markPending(device.id);
      const previousStatus = updateDeviceStatus(device.id, "deleted");
      performDelete(device)
        .then(() => {
          toast.success(
            device.trustType
              ? `Deleted device: ${device.displayName} (recoverable for 30 days)`
              : `Deleted device permanently: ${device.displayName}`
          );
        })
        .catch((err) => {
          if (previousStatus) updateDeviceStatus(device.id, previousStatus);
          toast.error(getErrorMessage(err));
        })
        .finally(() => {
          clearPending(device.id);
        });
    },
    [markPending, clearPending, updateDeviceStatus, performDelete]
  );

  const handleRestore = useCallback(
    async (device: Device) => {
      markPending(device.id);
      try {
        await performRestore(device);
        toast.success(`Restored device: ${device.displayName}`);
      } catch (err) {
        toast.error(getErrorMessage(err));
      } finally {
        clearPending(device.id);
      }
    },
    [markPending, clearPending, performRestore]
  );

  const handleDisableAndNotify = useCallback((device: Device) => {
    setLifecycleDialogDevice(device);
    setLifecycleDialogMode("disable");
  }, []);

  const handleDeleteAndNotify = useCallback((device: Device) => {
    setLifecycleDialogDevice(device);
    setLifecycleDialogMode("delete");
  }, []);

  const handleDialogAction = useCallback(
    async (device: Device) => {
      markPending(device.id);
      try {
        if (lifecycleDialogMode === "disable") {
          await setDeviceEnabled(device, false);
        } else {
          await performDelete(device);
        }
      } finally {
        clearPending(device.id);
      }
    },
    [lifecycleDialogMode, markPending, clearPending, setDeviceEnabled, performDelete]
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Devices"
        count={devices.length}
        filteredCount={filteredCount}
        actions={
          <>
            <DataAge updatedAt={dataUpdatedAt} />
            <Button
              variant="outline"
              size="sm"
              onClick={refetch}
              disabled={isLoading || isRefetching}
            >
              <RefreshCw
                className={`mr-2 h-4 w-4 ${isRefetching ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </>
        }
      />

      <DeviceTable
        devices={devices}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        onFilteredCountChange={setFilteredCount}
        actions={{
          onDisable: handleDisable,
          onEnable: handleEnable,
          onDelete: handleDelete,
          onRestore: handleRestore,
          onDisableAndNotify: handleDisableAndNotify,
          onDeleteAndNotify: handleDeleteAndNotify,
        }}
        pendingDeviceIds={pendingDeviceIds}
      />

      <DeviceLifecycleActionDialog
        device={lifecycleDialogDevice}
        mode={lifecycleDialogMode}
        onOpenChange={(open) => {
          if (!open) setLifecycleDialogDevice(null);
        }}
        onAction={handleDialogAction}
        onCompleted={() => {
          setLifecycleDialogDevice(null);
        }}
      />
    </div>
  );
}
