/**
 * The four kinds of service principal the Enterprise Apps page tells apart,
 * and which Graph reads a selection of them needs (ADR 0006).
 *
 * Pure, so the classification and the read plan are unit-tested and every
 * place that names a type (badge, selector, CSV) agrees.
 */
import { isMicrosoftOwned, MICROSOFT_TENANT_IDS } from "@/lib/apps/microsoftTenant";

export type AppType = "thirdParty" | "myOrg" | "microsoft" | "managedIdentity";

/** Selector order, labels and the one-sentence explanation each type carries. */
export const APP_TYPES: readonly { value: AppType; label: string; description: string }[] = [
  {
    value: "thirdParty",
    label: "Third-party",
    description: "Apps registered in another organization's tenant and added to yours, usually through consent.",
  },
  {
    value: "myOrg",
    label: "My org apps",
    description: "Apps registered in this tenant — the same apps as on the App Registrations page.",
  },
  {
    value: "microsoft",
    label: "Microsoft managed",
    description: "Microsoft's own apps, registered in a Microsoft tenant and managed by Microsoft.",
  },
  {
    value: "managedIdentity",
    label: "Managed identity",
    description: "Identities of Azure resources: Azure manages their lifecycle and credentials, and they have no owners.",
  },
];

/** Display label of a type. */
export function appTypeLabel(type: AppType): string {
  return APP_TYPES.find((t) => t.value === type)!.label;
}

/**
 * Classify one service principal, as Microsoft documents it: managed
 * identities by type; applications by the tenant that owns them. An app with
 * no owning tenant counts as third-party, so an unknown publisher is never
 * hidden from the default view.
 */
export function appTypeOf(
  sp: { servicePrincipalType: string; appOwnerOrganizationId: string | null },
  tenantId: string,
): AppType {
  if (sp.servicePrincipalType === "ManagedIdentity") return "managedIdentity";
  // Graph answers lower case; a stored tenant id may not be.
  if (sp.appOwnerOrganizationId?.toLowerCase() === tenantId.toLowerCase()) return "myOrg";
  if (isMicrosoftOwned(sp.appOwnerOrganizationId)) return "microsoft";
  return "thirdParty";
}

/** The Graph reads a selection needs. */
export interface AppTypeReads {
  /** Fast advanced read of third-party apps only. */
  thirdParty: boolean;
  /** Every application service principal (all three application types). */
  allApplications: boolean;
  managedIdentities: boolean;
}

/**
 * Which reads a selection needs. An empty selection means all types. My org
 * apps and Microsoft managed have no read of their own: any filter on the
 * owning tenant is an advanced query, which cannot `$expand`, and per-app
 * reads for thousands of Microsoft apps would be slower than the full read.
 * While the full read is cached (`fullCached`), it also serves the
 * third-party rows, and stays subscribed so a Refresh reloads it.
 */
export function readsFor(selection: readonly AppType[], fullCached: boolean): AppTypeReads {
  const all = selection.length === 0;
  const thirdParty = all || selection.includes("thirdParty");
  const allApplications =
    all || selection.includes("myOrg") || selection.includes("microsoft") || (thirdParty && fullCached);
  return {
    thirdParty: thirdParty && !allApplications,
    allApplications,
    managedIdentities: all || selection.includes("managedIdentity"),
  };
}

/**
 * Do the third-party rows come from the fast third-party read? While it is
 * the planned read, and also while a full read that replaces it is still
 * loading (or failed) and the fast read already has rows — so adding a type
 * never blanks the rows on screen.
 */
export function thirdPartyFromFastRead(reads: AppTypeReads, fullHasData: boolean, fastHasData: boolean): boolean {
  return reads.thirdParty || (!fullHasData && fastHasData);
}

/**
 * `$filter` of the fast third-party read: applications owned by neither this
 * tenant nor Microsoft. An advanced query (ConsistencyLevel: eventual +
 * $count); GUID literals are unquoted. Shared with the integration test.
 */
export function thirdPartyFilter(tenantId: string): string {
  const negation = [tenantId, ...MICROSOFT_TENANT_IDS]
    .map((id) => `not(appOwnerOrganizationId eq ${id})`)
    .join(" and ");
  return `servicePrincipalType eq 'Application' and ${negation}`;
}
