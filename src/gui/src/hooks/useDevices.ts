import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { getErrorMessage } from "@/lib/errors";
import { forgetDisabledSince } from "@/lib/lifecycle/disabledSince";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { DEVICE_READ_SCOPES } from "@/config/authConfig";
import type { Device, DeviceStatus, DeviceRegisteredOwner } from "@/types/device";

// ── Raw Graph API shapes ────────────────────────────────────────────────

interface GraphDevice {
  id: string;
  deviceId: string;
  displayName: string;
  accountEnabled: boolean;
  approximateLastSignInDateTime: string | null;
  registrationDateTime: string | null;
  operatingSystem: string | null;
  operatingSystemVersion: string | null;
  deviceOwnership: string | null;
  enrollmentType: string | null;
  isCompliant: boolean | null;
  isManaged: boolean | null;
  manufacturer: string | null;
  model: string | null;
  trustType: string | null;
  profileType: string | null;
}

interface GraphDeletedDevice extends GraphDevice {
  deletedDateTime: string | null;
}

interface GraphRegisteredOwner {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
  mail?: string | null;
}

/** An active device as the list read returns it, owners expanded inline. */
interface GraphDeviceWithOwners extends GraphDevice {
  registeredOwners: GraphRegisteredOwner[];
}

// ── Fetch logic ──────────────────────────────────────────────────────────

/** Keep owners that can be named and notified; map to the row shape. */
function toRegisteredOwners(owners: GraphRegisteredOwner[]): DeviceRegisteredOwner[] {
  return owners
    .filter((o) => o.displayName && (o.userPrincipalName || o.mail))
    .map((o) => ({
      id: o.id,
      displayName: o.displayName!,
      userPrincipalName: o.userPrincipalName || "",
      mail: o.mail || null,
    }));
}

interface FetchResult {
  devices: Device[];
}

async function fetchDevices(graphFetch: GraphFetchFn): Promise<FetchResult> {
  const selectFields =
    "id,deviceId,displayName,accountEnabled,approximateLastSignInDateTime," +
    "registrationDateTime,operatingSystem,operatingSystemVersion,deviceOwnership," +
    "enrollmentType,isCompliant,isManaged,manufacturer,model,trustType,profileType";

  // 1. All active devices, registered owners expanded inline — one list read
  //    instead of one owner call per device. A BASIC query on purpose: the
  //    advanced-query pipeline (ConsistencyLevel + $count, which this read
  //    used to send without ever reading the count) rejects $expand. The
  //    expansion caps at 20 items, irrelevant here: the registered owner is
  //    the single user who joined or registered the device. Pinned in
  //    tests/integration/list-loading.int.test.ts.
  //
  // 2. Soft-deleted devices from the recycle bin, in parallel (non-fatal).
  //    Read from /beta: device soft delete is a preview feature and Microsoft
  //    documents the device cast of deletedItems only there. Both versions
  //    accept the cast and answer 200 (verified live 2026-08), so a v1.0 read
  //    that the preview does not feed would be indistinguishable from an empty
  //    recycle bin — the failure mode where "nothing shown" reads as "nothing
  //    deleted". Same reason the app registrations hook reads deleted apps
  //    from beta. Move to v1.0 once the feature is GA. Their owners are not
  //    read: the navigation answers 404 on a deleted device.
  const [devices, deletedDevices] = await Promise.all([
    fetchAllPages<GraphDeviceWithOwners>(
      graphFetch,
      `/devices?$select=${selectFields}&$expand=registeredOwners&$top=999`,
      DEVICE_READ_SCOPES
    ),
    fetchAllPages<GraphDeletedDevice>(
      graphFetch,
      `https://graph.microsoft.com/beta/directory/deletedItems/microsoft.graph.device?$select=${selectFields},deletedDateTime&$top=999`,
      DEVICE_READ_SCOPES
    ).catch((err): GraphDeletedDevice[] => {
      console.warn("[Devices] Could not fetch deleted devices:", err);
      return [];
    }),
  ]);

  // 3. Assemble final Device objects
  const assembledDevices: Device[] = devices.map((device): Device => ({
    id: device.id,
    deviceId: device.deviceId,
    displayName: device.displayName,
    accountEnabled: device.accountEnabled,
    status: device.accountEnabled ? "enabled" : "disabled",
    approximateLastSignInDateTime: device.approximateLastSignInDateTime,
    registrationDateTime: device.registrationDateTime,
    operatingSystem: device.operatingSystem,
    operatingSystemVersion: device.operatingSystemVersion,
    deviceOwnership: device.deviceOwnership,
    enrollmentType: device.enrollmentType,
    isCompliant: device.isCompliant,
    isManaged: device.isManaged,
    manufacturer: device.manufacturer,
    model: device.model,
    trustType: (device.trustType as Device["trustType"]) ?? null,
    profileType: device.profileType,
    deletedDateTime: null,
    // No `?? []`: Graph returns the expanded array on every device (pinned in
    // list-loading.int.test.ts), and a silent default would read as "no owner".
    registeredOwners: toRegisteredOwners(device.registeredOwners),
  }));

  // Surface deleted devices as synthetic entries
  for (const del of deletedDevices) {
    assembledDevices.push({
      id: del.id,
      deviceId: del.deviceId,
      displayName: del.displayName,
      accountEnabled: del.accountEnabled,
      status: "deleted",
      approximateLastSignInDateTime: del.approximateLastSignInDateTime,
      registrationDateTime: del.registrationDateTime,
      operatingSystem: del.operatingSystem,
      operatingSystemVersion: del.operatingSystemVersion,
      deviceOwnership: del.deviceOwnership,
      enrollmentType: del.enrollmentType,
      isCompliant: del.isCompliant,
      isManaged: del.isManaged,
      manufacturer: del.manufacturer,
      model: del.model,
      trustType: (del.trustType as Device["trustType"]) ?? null,
      profileType: del.profileType,
      deletedDateTime: del.deletedDateTime ?? null,
      registeredOwners: [],
    });
  }

  return { devices: assembledDevices };
}

// ── React Query hook ────────────────────────────────────────────────────

/**
 * Fetches all Entra ID devices with their registered owners.
 *
 * Loads ONCE per tenant and session (staleTime: Infinity) — owners arrive in
 * the same list read, so the cost is ~N/999 requests. Lifecycle actions patch
 * the cached row (updateDeviceStatus); external changes appear via the
 * manual Refresh button.
 */
export function useDevices() {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();

  // Tenant-scoped key: each connected tenant keeps its own cached snapshot
  const queryKey = useMemo(() => ["devices", tenantKey] as const, [tenantKey]);

  const { data, isLoading, isRefetching, error, dataUpdatedAt } = useQuery({
    queryKey,
    queryFn: () => {
      // A list read afresh (Refresh) must not keep "disabled since" times read before it.
      forgetDisabledSince(queryClient, tenantKey);
      return fetchDevices(graphFetch);
    },
    staleTime: Infinity,
    // Session cache: never garbage-collect the snapshot, so returning to
    // this page later doesn't silently re-run the expensive full fetch.
    gcTime: Infinity,
    // No placeholderData here: a same-key refetch keeps showing current
    // data natively, and on a tenant switch (key change) placeholderData
    // would show the OLD tenant's rows as if they were current.
  });

  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  /**
   * Optimistically flip the lifecycle status of a single device.
   * Used by disable/enable/delete/restore actions. Returns the previous
   * status so the caller can roll back on failure.
   */
  const updateDeviceStatus = useCallback(
    (deviceObjectId: string, nextStatus: DeviceStatus): DeviceStatus | null => {
      let previous: DeviceStatus | null = null;
      forgetDisabledSince(queryClient, tenantKey, deviceObjectId);
      queryClient.setQueryData<FetchResult>(
        queryKey,
        (prev) => {
          if (!prev) return prev;
          return {
            devices: prev.devices.map((device) => {
              if (device.id !== deviceObjectId) return device;
              previous = device.status;
              return {
                ...device,
                status: nextStatus,
                deletedDateTime:
                  nextStatus === "deleted"
                    ? device.deletedDateTime ?? new Date().toISOString()
                    : nextStatus === "enabled"
                      ? null
                      : device.deletedDateTime,
              };
            }),
          };
        }
      );
      return previous;
    },
    [queryClient, queryKey, tenantKey]
  );

  return {
    devices: data?.devices ?? [],
    isLoading,
    isRefetching,
    error: error ? getErrorMessage(error) : null,
    dataUpdatedAt,
    refetch,
    updateDeviceStatus,
  };
}
