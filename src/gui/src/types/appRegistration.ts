import type { AppActivitySummary } from "./enterpriseApp";
import { tierText, type Tier } from "@/lib/tiers";

// TypeScript interfaces for App Registration data structures

/** Owner of an app registration */
export interface AppOwner {
  id: string;
  displayName: string;
  userPrincipalName: string;
}

/** A single permission (delegated or application) assigned to an app */
export interface AppPermission {
  /** Human-readable permission name, e.g. "Mail.Read" */
  name: string;
  /** "Delegated" (OAuth2PermissionGrant) or "Application" (AppRole) */
  type: "Delegated" | "Application";
  /** Resource the permission applies to (e.g. "Microsoft Graph") */
  resourceDisplayName: string;
  /**
   * Tier of a Microsoft Graph application permission (`tierForPermission`);
   * null = Unclassified (delegated, another API, not tiered), undefined = the
   * permission's API could not be read.
   */
  tier: Tier | null | undefined;
  /** Application permissions: the app role's id, which matches a requested permission to its grant. */
  appRoleId?: string;
}

// ── Credential types ───────────────────────────────────────────────────

export type CredentialType = "Secret" | "Certificate" | "FederatedIdentity";
export type CredentialStatus = "active" | "expiring" | "expired";

/** A single credential (secret, certificate, or federated identity) attached to an app */
export interface AppCredential {
  type: CredentialType;
  displayName: string | null;
  keyId: string;
  startDateTime: string | null;
  expiryDateTime: string | null;
  status: CredentialStatus;
  /** Last 4 characters of a client secret */
  hint?: string;
  /** Federated identity: issuer URL */
  issuer?: string;
  /** Federated identity: subject identifier */
  subject?: string;
}

/**
 * Lifecycle status of an App Registration (application object).
 * - "enabled": The app registration exists and is enabled for sign-in
 *              (Application.isDisabled === false).
 * - "disabled": The app registration exists but has been disabled via the
 *               beta Graph API (Application.isDisabled === true). Sign-in
 *               is blocked but the object still exists and can be reactivated.
 * - "deleted":  The app registration has been (soft-)deleted and is currently
 *               in the recycle bin. It can be restored for 30 days, after
 *               which it is purged permanently.
 */
export type AppRegistrationStatus = "enabled" | "disabled" | "deleted";

/** Represents an App Registration (application object) in the tenant */
export interface AppRegistration {
  /** Application object ID */
  id: string;
  /** Client ID */
  appId: string;
  displayName: string;
  /** When the application was created */
  createdDateTime: string | null;
  /** Sign-in audience: "AzureADMyOrg", "AzureADMultipleOrgs", etc. */
  signInAudience: string | null;
  /** Tags on the application */
  tags: string[];
  /** Description / notes */
  notes: string | null;
  /**
   * `serviceManagementReference`: the app's entry in the service or asset
   * management database (CMDB), so it keeps a team contact when owners leave.
   * Free text, 1–1024 characters; null = not set.
   */
  serviceManagementReference: string | null;
  /** Home page URL from web config */
  homepage: string | null;
  /** All credentials attached to this app registration */
  credentials: AppCredential[];
  /** Owners of this app registration */
  owners: AppOwner[];
  /** Configured (requested) permissions from requiredResourceAccess */
  permissions: AppPermission[];
  /**
   * Application permissions granted to the app's service principal in this
   * tenant, from the Enterprise Apps read (spec ui-refocus, decision 8c) —
   * only these take effect and give the app its tier. [] = no service
   * principal, no grant or deleted; undefined = still loading; null = unknown
   * (`grantedPermissionsOf`).
   */
  grantedPermissions?: AppPermission[] | null;
  /**
   * Lifecycle status of the App Registration itself (not the Service Principal).
   * Derived from `Application.isDisabled` (beta) and deleted-items discovery.
   */
  registrationStatus: AppRegistrationStatus;
  /** When the app was soft-deleted (ISO timestamp). Only set when status is "deleted". */
  deletedDateTime?: string | null;
  /**
   * Whether the associated service principal is enabled (null if no SP exists).
   * This is DIFFERENT from `registrationStatus` — a service principal can be
   * independently enabled or disabled from the app registration itself.
   * `undefined` = not loaded yet (a separate, slower query) — never render it
   * as "No SP".
   */
  accountEnabled?: boolean | null;
  /**
   * Object id of the associated service principal, read with `accountEnabled`;
   * what the service principal badge's "disabled since" read targets.
   * `undefined` = not loaded yet, or no service principal.
   */
  servicePrincipalId?: string;
  /**
   * Most recent sign-in activity (resolved from service principal via appId).
   * `undefined` = not loaded yet — never render or count it as "Never".
   */
  lastActivity?: AppActivitySummary | null;
}

/** Diagnostic info for a single sign-in data source query */
export interface ActivitySourceDiagnostic {
  /** Human-readable source name */
  source: string;
  /** Whether the query succeeded */
  status: "ok" | "error";
  /** Number of records returned (when status is ok) */
  itemCount?: number;
  /** Raw error message (for logging / admin panel) */
  errorMessage?: string;
  /** User-facing hint explaining the issue */
  hint?: string;
}

/** Tier cell of an app with no granted application permission (spec ui-refocus, decision 8a). */
export const NO_APP_TIER = "—";

/**
 * Rank of an application permission's tier, most privileged first (decision
 * 8b): T0 > Unknown > T1 > Unclassified > T2. An unknown permission could be
 * T0 and an unclassified one more than T2, so an app never reads more
 * harmless than it is.
 */
const APP_TIER_ORDER: readonly (Tier | null | undefined)[] = ["t0", undefined, "t1", null, "t2"];

/** Sort rank of a permission's tier in the app lists; see APP_TIER_ORDER. */
export function appTierRank(tier: Tier | null | undefined): number {
  return APP_TIER_ORDER.indexOf(tier);
}

/**
 * Text of the Tier column on App Registrations and Enterprise Apps, also its
 * filter values, in sort order: APP_TIER_ORDER, then "—" (no granted
 * application permission) last (decision 8b).
 */
export const APP_TIER_OPTIONS: readonly string[] = [...APP_TIER_ORDER.map(tierText), NO_APP_TIER];

/**
 * An app's tier (decisions 7, 8a, 8b): the highest of its granted APPLICATION
 * permissions by APP_TIER_ORDER — delegated ones carry no tier. "none"
 * without any granted application permission.
 */
export function appTier(permissions: readonly AppPermission[]): Tier | null | undefined | "none" {
  const tiers = permissions.filter((p) => p.type === "Application").map((p) => p.tier);
  if (tiers.length === 0) return "none";
  return tiers.reduce((top, t) => (appTierRank(t) < appTierRank(top) ? t : top));
}

/** The Tier column's text of an app; see APP_TIER_OPTIONS. */
export function appTierText(permissions: readonly AppPermission[]): string {
  const tier = appTier(permissions);
  return tier === "none" ? NO_APP_TIER : tierText(tier);
}

/**
 * appId → application permissions granted to that app's service principal,
 * from the Enterprise Apps rows (decision 8c). Delegated grants are left out:
 * they carry no tier.
 */
export function grantedByAppId(
  servicePrincipals: readonly { appId: string; permissions: readonly AppPermission[] }[]
): Map<string, AppPermission[]> {
  return new Map(
    servicePrincipals.map((sp) => [sp.appId, sp.permissions.filter((p) => p.type === "Application")])
  );
}

/**
 * The granted application permissions of one app registration (decision 8c).
 * `grants` is the map from `grantedByAppId`, undefined while it loads, null
 * when it failed or cannot be read. A deleted app holds none. An app the
 * grants read has no row for holds none — unless a service principal is known
 * for it elsewhere (`hasServicePrincipal`, e.g. created after that read):
 * then its grants are unknown, never "none".
 */
export function grantedPermissionsOf(
  app: Pick<AppRegistration, "appId" | "registrationStatus">,
  grants: Map<string, AppPermission[]> | null | undefined,
  hasServicePrincipal: boolean
): AppPermission[] | null | undefined {
  if (app.registrationStatus === "deleted") return [];
  if (!grants) return grants;
  return grants.get(app.appId) ?? (hasServicePrincipal ? null : []);
}

/**
 * Application permissions an app registration requests but holds no grant
 * for: they take no effect (decision 8). Matched by app role id, which both
 * reads carry, so an unnamed permission still finds its grant.
 */
export function requestedNotGranted(
  requested: readonly AppPermission[],
  granted: readonly AppPermission[]
): AppPermission[] {
  const grantedIds = new Set(granted.map((p) => p.appRoleId));
  return requested.filter((p) => p.type === "Application" && !grantedIds.has(p.appRoleId));
}

/**
 * Join the names of a single permission type into one cell value.
 *
 * Delegated and Application permissions carry very different risk — an
 * Application permission applies without any signed-in user — so exports
 * list them in separate columns instead of one merged blob where the
 * distinction is invisible.
 */
export function formatPermissionNames(
  permissions: AppPermission[],
  type: AppPermission["type"]
): string {
  return permissions
    .filter((p) => p.type === type)
    .map((p) => p.name)
    .join("; ");
}

/** Longest `serviceManagementReference` Graph accepts (400 InvalidLength above; DEV 2026-12-08). */
export const SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH = 1024;
