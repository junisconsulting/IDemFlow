/**
 * Plain-text projection of the Access Analyzer result — the shared basis
 * for the Excel and PDF exports. Every cell string is derived here (from the
 * same label maps the on-screen table uses), so the exports and the table match.
 *
 * Kept pure: no React, no jsPDF, no network — just data → strings, so it is
 * unit-testable and safe to import from anywhere.
 */

import {
  TIER_LABEL_SHORT,
  TIER_UNKNOWN_LABEL,
  azureLevelText,
  highestTier,
  tierText,
} from "@/lib/tiers";
import { azureRoleLevel } from "@/lib/tiering/roleTiering";
import { isAccessPolicyRow } from "@/lib/access/keyVaultAccess";
import {
  PLANE_LABEL,
  SCOPE_LABEL,
  STATE_LABEL,
} from "@/lib/access/accessLabels";
import {
  getEntraAppRegistrationUrl,
  getEntraDeviceUrl,
  getEntraGroupUrl,
  getEntraServicePrincipalUrl,
} from "@/lib/urls";
import type { CsvColumn } from "@/lib/csv-export";
import type {
  AccessAssignment,
  AppPermissionGrant,
  GroupMembership,
  OwnedObject,
  OwnedObjectKind,
  PrincipalKind,
  AccessResult,
} from "@/types/access";
import type { AppCredential } from "@/types/appRegistration";

/** Everything the export headers need that is not in the result itself. */
export interface AccessReportMeta {
  principalDisplayName: string;
  /**
   * The second line under the name: a user's UPN, an application's client id.
   * One field rather than one per kind — the header only ever shows whichever
   * identifier the reader would recognise.
   */
  principalSubtitle: string;
  principalId: string;
  principalKind: PrincipalKind;
  tenantName: string;
  tenantId: string;
  generatedAt: Date;
}

/** Human label per owned-object kind. */
export const OWNED_KIND_LABEL: Record<OwnedObjectKind, string> = {
  appRegistration: "App registration",
  servicePrincipal: "Service principal",
  group: "Group",
  device: "Device",
};

/** Service (plane) name, e.g. "Exchange Online". */
export function planeText(a: AccessAssignment): string {
  return PLANE_LABEL[a.plane];
}

/** Role name, with the role id as the fallback (mirrors renderRoleCell). */
export function roleText(a: AccessAssignment): string {
  const name = a.roleName || a.roleId;
  // Folded into the one cell rather than given a column of its own: only
  // Exchange application RBAC populates it, so a column would be empty on every
  // other row of every other report.
  return a.roleDetail ? `${name} (${a.roleDetail})` : name;
}

/** How the role is held: "Direct" or "via {group}" (mirrors renderViaCell). */
export function viaText(a: AccessAssignment): string {
  return a.via.kind === "direct" ? "Direct" : `via ${a.via.groupName}`;
}

/**
 * Scope as one string: just "Tenant" at tenant level, else "{level}: {name}"
 * with the raw scope id as the fallback name (mirrors renderScopeCell).
 */
export function scopeText(a: AccessAssignment): string {
  if (a.scopeLevel === "tenant") return SCOPE_LABEL.tenant;
  return `${SCOPE_LABEL[a.scopeLevel]}: ${a.scopeName ?? a.scopeId}`;
}

/**
 * State label, e.g. "Permanent" / "PIM (eligible)". An Azure row reads "Active":
 * Resource Graph shows a PIM activation or a time-bound assignment the same as a
 * standing one, so "Permanent" would claim more than the read knows.
 */
export function stateText(a: AccessAssignment): string {
  return a.plane === "azure" ? "Active" : STATE_LABEL[a.state];
}

/**
 * The Tier cell of a role row, the same text the page's badge shows: T0–T2 for
 * Entra roles; for Azure roles IDemFlow's three Azure levels, read from the role
 * definition id at export time; "—" for Key Vault access policies, which are
 * not roles.
 */
export function assignmentTierText(a: AccessAssignment): string {
  if (a.plane !== "azure") return tierText(a.tier);
  return isAccessPolicyRow(a) ? "—" : azureLevelText(azureRoleLevel(a.roleId));
}

/** Apps and service principals carry a privilege tier; groups and devices have none. */
function carriesPrivilege(o: OwnedObject): boolean {
  return o.kind === "appRegistration" || o.kind === "servicePrincipal";
}

/**
 * "Highest tier" as both the page KPI and the PDF show it: the most privileged
 * T0–T2 tier across directory roles, owned applications and the principal's own
 * application permissions. Azure roles sit on another scale and never count.
 * "Unknown" while a tier is unknown and no T0 is known — unknown is never none;
 * "—" when nothing is tiered at all.
 */
export function highestTierText(
  result: Pick<AccessResult, "entra" | "ownership" | "appPermissions">,
): string {
  const tiers = [
    ...result.entra.map((a) => a.tier),
    ...result.ownership.filter(carriesPrivilege).map((o) => o.privilegeTier),
    ...result.appPermissions.map((p) => p.tier),
  ];
  const top = highestTier(tiers.filter((t) => t !== undefined));
  if (top !== "t0" && tiers.includes(undefined)) return TIER_UNKNOWN_LABEL;
  return top ? TIER_LABEL_SHORT[top] : "—";
}

/**
 * All role assignments as one flat list, in the same section order the page
 * renders. Each row keeps its `plane`, so the Service column stays correct.
 */
export function flattenAssignments(
  result: AccessResult,
): AccessAssignment[] {
  return [
    ...result.entra,
    ...result.azure,
    ...result.exchange,
    ...result.sharepoint,
    ...result.fabric,
    ...result.defender,
    ...result.billing,
  ];
}

/**
 * A direct link to the resource a role applies to, when one exists. Uses the
 * URL the analyzer already resolved (SharePoint site, Fabric workspace) and
 * builds the deterministic Azure portal deep-link for resource-hierarchy
 * scopes. Tenant-wide Entra roles, Exchange, Defender, Billing and management
 * groups have no single resource address, so they return "".
 */
export function resourceLink(a: AccessAssignment): string {
  if (a.scopeUrl) return a.scopeUrl;
  if (
    a.plane === "azure" &&
    (a.scopeLevel === "subscription" ||
      a.scopeLevel === "resourceGroup" ||
      a.scopeLevel === "resource")
  ) {
    // scopeId is the ARM id (starts with "/"); this opens it in the portal.
    return `https://portal.azure.com/#@/resource${a.scopeId}`;
  }
  return "";
}

/** A direct link to a group in the Entra portal. */
export function groupMembershipLink(g: GroupMembership): string {
  return getEntraGroupUrl(g.id);
}

/** A direct link to an owned object in the Entra portal, per kind. */
export function ownedObjectLink(o: OwnedObject): string {
  switch (o.kind) {
    case "appRegistration":
      return o.appId ? getEntraAppRegistrationUrl(o.appId) : "";
    case "servicePrincipal":
      return o.appId ? getEntraServicePrincipalUrl(o.objectId, o.appId) : "";
    case "group":
      return getEntraGroupUrl(o.objectId);
    case "device":
      return getEntraDeviceUrl(o.objectId);
  }
}

/** Filename-safe slug from a display name, falling back to the object id. */
export function slugify(name: string, fallback: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

/** CSV columns for the flattened role assignments. */
export const ACCESS_CSV_COLUMNS: CsvColumn<AccessAssignment>[] = [
  { header: "Service", accessor: planeText },
  { header: "Role", accessor: roleText },
  { header: "Scope", accessor: scopeText },
  { header: "Via", accessor: viaText },
  { header: "State", accessor: stateText },
  { header: "Tier", accessor: assignmentTierText },
  { header: "Link", accessor: resourceLink },
];

/** An owned app whose permissions and roles carry no tier at all (decision 75): not "Unclassified". */
export const NO_TIERED_PERMISSIONS = "No tiered permissions";

/** Owned-object privilege as text: the tier plus up to two reasons; empty for groups and devices. */
export function ownedPrivilegeText(o: OwnedObject): string {
  if (!carriesPrivilege(o)) return "";
  const tier = o.privilegeTier === null ? NO_TIERED_PERMISSIONS : tierText(o.privilegeTier);
  const reasons = o.privilegeReasons?.slice(0, 2).join(", ");
  return reasons ? `${tier} — ${reasons}` : tier;
}

/**
 * The export tables — one per web-UI section — each as a header row followed by
 * data rows. Shared by the Excel sheets (one table per sheet) and unit-tested
 * here; kept as plain `string[][]` so no export lib leaks in.
 */

/** Role assignments across all seven planes (the CSV column set). */
export function roleAssignmentTable(result: AccessResult): string[][] {
  const rows = flattenAssignments(result);
  return [
    ACCESS_CSV_COLUMNS.map((c) => c.header),
    ...rows.map((r) => ACCESS_CSV_COLUMNS.map((c) => String(c.accessor(r) ?? ""))),
  ];
}

/** Direct group memberships, one filterable column per flag. */
export function groupMembershipTable(result: AccessResult): string[][] {
  const yesNo = (b: boolean) => (b ? "yes" : "no");
  return [
    ["Group", "Category", "Role-assignable", "Dynamic", "On-prem synced", "Link"],
    ...result.groupMemberships.map((g) => [
      g.displayName,
      g.category,
      yesNo(g.isAssignableToRole),
      yesNo(g.isDynamic),
      yesNo(g.isOnPremSynced),
      groupMembershipLink(g),
    ]),
  ];
}

/** Owned directory objects (apps, service principals, groups, devices). */
export function ownedObjectTable(result: AccessResult): string[][] {
  return [
    ["Name", "Kind", "Detail", "Status", "Privilege", "Link"],
    ...result.ownership.map((o) => [
      o.appId ? `${o.displayName} (${o.appId})` : o.displayName,
      OWNED_KIND_LABEL[o.kind],
      o.detail ?? o.notes ?? "",
      o.status ? (o.status === "enabled" ? "Enabled" : "Disabled") : "",
      ownedPrivilegeText(o),
      ownedObjectLink(o),
    ]),
  ];
}

/**
 * API permissions — the application and delegated sections in one sheet.
 *
 * One sheet rather than two, unlike on screen: a spreadsheet reader filters and
 * pivots on a Type column, which is exactly the distinction the two on-screen
 * sections make with headings instead. The columns that apply to only one kind
 * (Tier, Consent) are simply blank on the other.
 */
export function appPermissionTable(result: AccessResult): string[][] {
  const consentText = (p: AppPermissionGrant): string => {
    if (p.permissionType === "application") return "";
    if (p.consentType === "AllPrincipals") return "Every user in the tenant";
    const n = p.userCount ?? 0;
    return n === 1 ? "1 user" : `${n} users`;
  };
  return [
    ["Type", "Permission", "API", "API client ID", "Consent", "Tier"],
    ...[...result.appPermissions, ...result.delegatedGrants].map((p) => [
      p.permissionType === "application" ? "Application" : "Delegated",
      p.permission,
      p.resourceDisplayName,
      p.resourceAppId ?? "",
      consentText(p),
      p.permissionType === "application" ? tierText(p.tier) : "",
    ]),
  ];
}

/** Credentials that can authenticate AS the principal. */
export function credentialTable(result: AccessResult): string[][] {
  const typeLabel: Record<AppCredential["type"], string> = {
    Secret: "Client secret",
    Certificate: "Certificate",
    FederatedIdentity: "Federated identity",
  };
  const statusLabel: Record<AppCredential["status"], string> = {
    active: "Active",
    expiring: "Expires soon",
    expired: "Expired",
  };
  return [
    ["Type", "Name", "Expires", "Status", "Issuer", "Subject"],
    ...result.credentials.map((c) => [
      typeLabel[c.type],
      c.displayName ?? "",
      // A federated credential genuinely never expires; leaving the cell empty
      // would read as "unknown" in a spreadsheet, where there is no footnote.
      c.type === "FederatedIdentity"
        ? "Never expires"
        : (c.expiryDateTime?.slice(0, 10) ?? ""),
      statusLabel[c.status],
      c.issuer ?? "",
      c.subject ?? "",
    ]),
  ];
}
