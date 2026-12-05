/**
 * Types for managing API permissions on app registrations and service
 * principals.
 *
 * WHY A NEW TYPE next to `AppPermission` (types/appRegistration.ts): that one
 * is a display projection for the list pages — a name, a type and a resource
 * label, with no identity. Changing a permission needs the identity of the
 * thing being changed (which GUID, on which resource service principal, and
 * which grant object currently carries it), and it needs to distinguish a
 * permission an app DECLARES from one an admin actually CONSENTED to. The list
 * pages never had to tell those apart because each of them only ever read one
 * of the two.
 */

import type { Tier } from "@/lib/tiers";

/**
 * Delegated permissions act on behalf of a signed-in user and are capped by
 * that user's own rights; application permissions apply with no user at all.
 * The distinction drives both the Graph write path and the UI, so it is one
 * type rather than a boolean.
 */
export type PermissionType = "Application" | "Delegated";

/**
 * How a permission currently stands on one object.
 *
 * The three states exist because declaring and consenting are separate acts in
 * Entra, and an admin who cannot see which of the two is missing cannot fix the
 * right one:
 * - "configured": the app registration declares it; nobody has consented, so
 *   it grants nothing yet.
 * - "granted": declared and consented — actually in effect.
 * - "granted-undeclared": consented directly on the service principal without
 *   the app registration declaring it. Effective, but invisible in the app
 *   registration's own permission list — the drift where a permission is
 *   granted on the service principal but not declared on the app registration.
 */
export type PermissionStatus = "configured" | "granted" | "granted-undeclared";

/** One permission row, merged across declaration and grant state. */
export interface ManagedApiPermission {
  /** Stable row key: resource + permission + type. */
  key: string;
  /** Client id of the resource API (e.g. Microsoft Graph). */
  resourceAppId: string | null;
  /** Object id of the resource API's service principal, when resolvable. */
  resourceId: string | null;
  resourceDisplayName: string;
  /**
   * appRole.id or oauth2PermissionScope.id. Empty when the resource catalog
   * could not be read — a delegated grant names its permissions, so the row is
   * still meaningful without the GUID.
   */
  permissionId: string;
  /** Permission value, e.g. "Mail.Send". */
  name: string;
  type: PermissionType;
  /** adminConsentDescription / description from the resource, when available. */
  description: string | null;
  status: PermissionStatus;
  /**
   * Tier from `tierForPermission`: Microsoft Graph APPLICATION permissions
   * only, null = Unclassified, undefined = the permission's API could not be read.
   *
   * A delegated permission never exceeds the signed-in user's own rights, so
   * the same name carries different risk in each form; one badge for both
   * would flatten exactly the distinction this sheet exists to show. Delegated
   * rows are always null. Computed once here so no render site can disagree.
   */
  tier: Tier | null | undefined;
  /** appRoleAssignment id — present only when granted as an application permission. */
  assignmentId?: string;
  /** oauth2PermissionGrant id — present only when granted as a delegated permission. */
  grantId?: string;
  /**
   * How many users hold this delegated permission through their OWN consent
   * (`consentType: "Principal"`), separate from tenant-wide admin consent.
   *
   * Revoking admin consent does NOT touch those grants: the access survives.
   * An admin who cannot see the count will believe a revoke was complete when
   * it was not, so the number is carried on the row and stated in the revoke
   * dialog. Always 0 for application permissions — app roles have no per-user
   * form.
   */
  principalConsentCount: number;
}

// ── Resource API catalog ────────────────────────────────────────────────

/** One permission a resource API publishes. */
export interface ApiPermissionDefinition {
  id: string;
  /** The `value`, e.g. "Mail.Send" — what grants and the UI use. */
  name: string;
  displayName: string | null;
  description: string | null;
}

/**
 * What one resource API publishes, keyed for lookup by BOTH its object id and
 * its client id — `requiredResourceAccess` names a resource by client id while
 * grants name it by object id, and every merge needs to cross between them.
 * (A two-key cache: resource appId and resource object id.)
 */
export interface ResourceApiCatalog {
  /** Service principal object id. */
  id: string;
  /** Client id. */
  appId: string;
  displayName: string;
  appRoles: ApiPermissionDefinition[];
  delegatedScopes: ApiPermissionDefinition[];
}

// ── Change plan ─────────────────────────────────────────────────────────

/** Identity of one permission being added or removed. */
export interface PermissionRef {
  resourceAppId: string;
  resourceId: string | null;
  resourceDisplayName: string;
  permissionId: string;
  name: string;
  type: PermissionType;
}

/**
 * One Graph operation in a change plan.
 *
 * Declaration changes collapse into a SINGLE `update-declaration` operation
 * because they all rewrite the same `requiredResourceAccess` collection on the
 * same application object. Issuing one PATCH per permission would be N
 * read-modify-write cycles racing each other over one array.
 *
 * Delegated grants collapse per resource for the same reason: Entra stores one
 * grant object per (client, resource, consentType) whose `scope` is a single
 * space-separated string.
 */
export type PermissionOperation =
  | {
      kind: "create-service-principal";
      /** Client id of the app registration the enterprise application is created for. */
      appId: string;
    }
  | { kind: "update-declaration"; add: PermissionRef[]; remove: PermissionRef[] }
  | { kind: "grant-app-role"; permission: PermissionRef }
  | { kind: "revoke-app-role"; permission: PermissionRef; assignmentId: string }
  | {
      kind: "grant-delegated";
      resourceId: string;
      resourceDisplayName: string;
      permissions: PermissionRef[];
    }
  | {
      kind: "revoke-delegated";
      resourceId: string;
      resourceDisplayName: string;
      grantId: string;
      permissions: PermissionRef[];
    };

/** Outcome of one executed operation, mirroring the baselines apply engine. */
export interface PermissionOperationResult {
  operation: PermissionOperation;
  outcome: "applied" | "skipped" | "failed";
  /** Why it was skipped — never left implicit. */
  skipReason?: string;
  errorMessage?: string;
}

// ── Raw Graph shapes ────────────────────────────────────────────────────

/** One entry of an application's `requiredResourceAccess`. */
export interface GraphRequiredResourceAccess {
  resourceAppId: string;
  resourceAccess: GraphResourceAccess[];
}

/** One declared permission. `type` is Graph's own spelling, not ours. */
export interface GraphResourceAccess {
  id: string;
  /** "Role" = application permission, "Scope" = delegated permission. */
  type: "Role" | "Scope";
}

/** One `appRoleAssignment` held by a service principal. */
export interface GraphAppRoleAssignment {
  id: string;
  appRoleId: string;
  resourceId: string;
  resourceDisplayName?: string | null;
}

/** One `oauth2PermissionGrant`. `scope` is ONE space-separated string. */
export interface GraphOauth2PermissionGrant {
  id: string;
  clientId: string;
  resourceId: string;
  consentType: string;
  scope: string;
}
