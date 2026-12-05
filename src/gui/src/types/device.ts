/**
 * Lifecycle status of a device.
 * - "enabled":  active device object, can authenticate (accountEnabled === true)
 * - "disabled": active device object, sign-in blocked (accountEnabled === false)
 * - "deleted":  soft-deleted, currently in the recycle bin. Recoverable for
 *               30 days from `deletedDateTime`, after which Entra ID purges
 *               the object together with its BitLocker recovery keys and LAPS
 *               passwords. Device soft delete is a PREVIEW feature covering
 *               Entra joined, hybrid joined and registered devices only —
 *               objects without a trust type (Graph-created, non-persistent
 *               VDI, printers, secure VMs) are still hard-deleted immediately
 *               and never appear in the recycle bin.
 */
export type DeviceStatus = "enabled" | "disabled" | "deleted";

export type DeviceTrustType = "AzureAd" | "ServerAd" | "Workplace" | null;

export interface DeviceRegisteredOwner {
  id: string;
  displayName: string;
  userPrincipalName: string;
  mail: string | null;
}

export interface Device {
  id: string;
  deviceId: string;
  displayName: string;
  accountEnabled: boolean;
  status: DeviceStatus;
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
  trustType: DeviceTrustType;
  profileType: string | null;
  deletedDateTime: string | null;
  registeredOwners: DeviceRegisteredOwner[];
}
