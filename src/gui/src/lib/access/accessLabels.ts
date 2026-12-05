/**
 * Human labels for access-assignment fields — the single source of truth shared
 * by the on-screen table (AccessColumns), the CSV export and the PDF export,
 * so the three never drift. Kept free of JSX/React so the export code can import
 * it without pulling in the table component.
 */

import type {
  AccessPlane,
  AccessScopeLevel,
  AccessState,
} from "@/types/access";

/** Short human label per scope level. */
export const SCOPE_LABEL: Record<AccessScopeLevel, string> = {
  tenant: "Tenant",
  administrativeUnit: "Admin Unit",
  managementGroup: "Mgmt Group",
  subscription: "Subscription",
  resourceGroup: "Resource Group",
  resource: "Resource",
  exchangeOrganization: "Organization",
  exchangeManagementScope: "Management scope",
  site: "Site",
  fabricWorkspace: "Workspace",
  fabricCapacity: "Capacity",
  fabricApp: "App",
  fabricSemanticModel: "Semantic model",
  billingAccount: "Billing account",
  billingProfile: "Billing profile",
  invoiceSection: "Invoice section",
  billingDepartment: "Department",
  enrollmentAccount: "Enrollment account",
  billingCustomer: "Customer",
  other: "Scoped",
};

/** Label per assignment state (the text on the state badge). */
export const STATE_LABEL: Record<AccessState, string> = {
  "active-permanent": "Permanent",
  "active-pim": "PIM (active)",
  eligible: "PIM (eligible)",
};

/** Service name per access plane — the "Service" column in an export. */
export const PLANE_LABEL: Record<AccessPlane, string> = {
  entra: "Entra ID",
  azure: "Azure RBAC",
  exchange: "Exchange Online",
  sharepoint: "SharePoint",
  fabric: "Fabric",
  defender: "Defender XDR",
  billing: "Azure Billing",
};
