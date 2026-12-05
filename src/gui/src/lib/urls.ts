// Entra portal URL builders for deep-linking to admin portal blades

const ENTRA_PORTAL_BASE = "https://entra.microsoft.com";

/** Returns a direct link to the user's profile in the Entra admin portal */
export function getEntraUserUrl(userId: string): string {
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_UsersAndTenants/UserProfileMenuBlade/~/overview/userId/${userId}`;
}

/** Returns a direct link to the "Assigned roles" page of a user in the Entra admin portal */
export function getEntraUserRolesUrl(userId: string): string {
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_UsersAndTenants/UserProfileMenuBlade/~/AdministrativeRole/userId/${userId}`;
}

/** Returns a direct link to an App Registration in the Entra admin portal */
export function getEntraAppRegistrationUrl(appId: string): string {
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Overview/appId/${appId}/isMSAApp~/false`;
}

/** Returns a direct link to a group's overview in the Entra admin portal */
export function getEntraGroupUrl(groupId: string): string {
  // The group blade lives under Microsoft_AAD_IAM — not Microsoft_AAD_Groups,
  // which resolves to an empty page.
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Overview/groupId/${groupId}`;
}

/**
 * Returns a direct link to an enterprise application (service principal) in the
 * Entra admin portal. Needs both the SP object id and its app (client) id.
 */
export function getEntraServicePrincipalUrl(
  objectId: string,
  appId: string,
): string {
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Overview/objectId/${objectId}/appId/${appId}`;
}

/**
 * Returns a direct link to the "Permissions" page of an enterprise application
 * (its consented API permissions and app role assignments). Needs both ids.
 */
export function getEntraServicePrincipalPermissionsUrl(objectId: string, appId: string): string {
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Permissions/objectId/${objectId}/appId/${appId}`;
}

/** Returns a direct link to a device's overview in the Entra admin portal */
export function getEntraDeviceUrl(objectId: string): string {
  return `${ENTRA_PORTAL_BASE}/#view/Microsoft_AAD_Devices/DeviceDetailsMenuBlade/~/Overview/objectId/${objectId}`;
}
