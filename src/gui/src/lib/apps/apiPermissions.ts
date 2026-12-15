/**
 * Pure rules for managing API permissions on app registrations and service
 * principals.
 *
 * Everything here is a pure function over data the caller already read, for one
 * reason: every write in this feature is a READ-MODIFY-WRITE over a container
 * that Graph replaces wholesale, and getting the rebuilt container wrong is
 * silent, unrecoverable data loss. Two shapes have that property:
 *
 *   1. `PATCH /applications/{id}` REPLACES the entire `requiredResourceAccess`
 *      collection. A body containing only the permission being added deletes
 *      every other permission the app declared.
 *   2. `oauth2PermissionGrant.scope` is ONE space-separated string. A stale
 *      rewrite silently revokes scopes another admin consented to.
 *
 * So the builders below always return the FULL replacement value, and the
 * callers must feed them state re-read live immediately before the write —
 * never the React Query cache, which on the two app list pages has
 * `staleTime: Infinity` and can be hours old. Same rule, same reason as
 * `applyResource` in hooks/useBaselineApply.ts.
 */

import type { Tier } from "@/lib/tiers";
import { applicationPermissionTier, MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import { NO_ROLE_ID, NO_ROLE_LABEL } from "@/lib/access/appPermissions";
import { GraphApiError } from "@/lib/errors";
import type {
  ApiPermissionDefinition,
  GraphAppRoleAssignment,
  GraphOauth2PermissionGrant,
  GraphRequiredResourceAccess,
  ManagedApiPermission,
  PermissionOperation,
  PermissionRef,
  PermissionType,
  ResourceApiCatalog,
} from "@/types/apiPermission";

// ── Well-known resource APIs ────────────────────────────────────────────

/**
 * The APIs offered as one-click choices in the picker.
 *
 * Deliberately short: the APIs admins grant most often; every other API is
 * reachable by search or by pasting its client id. A long hardcoded catalogue
 * would rot — these two ids will not.
 */
export const WELL_KNOWN_RESOURCE_APIS: readonly { appId: string; displayName: string }[] = [
  { appId: MICROSOFT_GRAPH_APP_ID, displayName: "Microsoft Graph" },
  { appId: "fc780465-2017-40d4-a0c5-307022471b92", displayName: "WindowsDefenderATP" },
];

// ── Catalog indexing ────────────────────────────────────────────────────

/**
 * Index resource catalogs by BOTH object id and client id.
 *
 * `requiredResourceAccess` names a resource by client id while grants name it
 * by object id, and merging the two requires crossing between them.
 */
function indexCatalogs(
  catalogs: readonly ResourceApiCatalog[],
): Map<string, ResourceApiCatalog> {
  const index = new Map<string, ResourceApiCatalog>();
  for (const catalog of catalogs) {
    index.set(catalog.id, catalog);
    index.set(catalog.appId, catalog);
  }
  return index;
}

/** Find a permission definition by its GUID, across roles and delegated scopes. */
function definitionById(
  catalog: ResourceApiCatalog | undefined,
  id: string,
  type: PermissionType,
): ApiPermissionDefinition | undefined {
  const pool = type === "Application" ? catalog?.appRoles : catalog?.delegatedScopes;
  return pool?.find((d) => d.id === id);
}

/** Find a delegated permission definition by NAME — grants carry names, not GUIDs. */
function delegatedDefinitionByName(
  catalog: ResourceApiCatalog | undefined,
  name: string,
): ApiPermissionDefinition | undefined {
  return catalog?.delegatedScopes.find((d) => d.name === name);
}

/** Stable row key. A permission is unique per (resource, type, permission). */
export function permissionKey(
  resourceAppId: string | null,
  type: PermissionType,
  permissionIdOrName: string,
): string {
  return `${resourceAppId ?? "unknown"}|${type}|${permissionIdOrName}`;
}

/**
 * Tier of one permission: the tier data covers APPLICATION permissions only
 * (Microsoft Graph for now), matched by resource appId plus app role id (ADR 0017).
 * Every other permission is Unclassified (null); undefined for an application
 * permission whose API could not be read (`resourceAppId` null) — which API it
 * belongs to, and so its tier, is unknown.
 *
 * A delegated permission never exceeds the signed-in user's own rights, so the
 * same name carries different risk in each form and one badge for both would
 * flatten it. Exported because the list pages, the picker and the confirmation
 * dialogs need the identical rule.
 */
export function tierForPermission(
  resourceAppId: string | null,
  permission: { id: string; name: string },
  type: PermissionType,
): Tier | null | undefined {
  if (type !== "Application") return null;
  return applicationPermissionTier(resourceAppId, permission);
}

/**
 * Least-privilege hints for three broad Microsoft Graph application permissions
 * that have a narrower "ReadBasic" counterpart. Each text says what the broad one
 * reads on top, taken from Microsoft's own permission descriptions, so the admin
 * can judge whether the app needs it. A hint, not a tier: the tiers stay in the
 * tier data (ADR 0009).
 */
const LEANER_GRAPH_APPLICATION_PERMISSIONS: Readonly<Record<string, string>> = {
  "Group.Read.All":
    "Also reads the conversations of every Microsoft 365 group. If the app only needs basic group properties or members, Group.ReadBasic.All is enough.",
  "GroupMember.Read.All":
    "Also reads the basic properties of every group. If the app only reads who is a member of which group, GroupMember.ReadBasic.All is enough.",
  "User.Read.All":
    "Reads every profile property of every user. If the app only needs display name, first and last name, email address, user principal name, object ID and photo, User.ReadBasic.All is enough.",
};

/**
 * The least-privilege hint for one permission in the picker, or null. Only
 * Microsoft Graph application permissions have one; Graph names are unique
 * within that resource, so the name is the key.
 */
export function leanerPermissionHint(
  resourceAppId: string | null,
  permissionName: string,
  type: PermissionType,
): string | null {
  if (type !== "Application" || resourceAppId !== MICROSOFT_GRAPH_APP_ID) return null;
  const hint = LEANER_GRAPH_APPLICATION_PERMISSIONS[permissionName];
  return hint ? `${hint} Try the narrower one first.` : null;
}

// ── Merge ───────────────────────────────────────────────────────────────

/** Everything the merge needs, all of it already read by the caller. */
export interface MergeInput {
  /**
   * The app registration's `requiredResourceAccess`, or null for a bare
   * service principal (which has no declaration to hold).
   */
  declared: readonly GraphRequiredResourceAccess[] | null;
  appRoleAssignments: readonly GraphAppRoleAssignment[];
  /** ALL grants for this client — both consent types, deliberately unfiltered. */
  delegatedGrants: readonly GraphOauth2PermissionGrant[];
  catalogs: readonly ResourceApiCatalog[];
}

/**
 * Merge declaration state and grant state into one row per permission.
 *
 * The three resulting statuses are the point of the whole feature: the App
 * Registrations page has only ever seen declarations and the Enterprise Apps
 * page has only ever seen grants, so neither could show that a permission is
 * declared but never consented, or consented but never declared.
 */
export function mergeApiPermissions(input: MergeInput): ManagedApiPermission[] {
  const index = indexCatalogs(input.catalogs);
  const rows = new Map<string, ManagedApiPermission>();

  /**
   * Status for a grant with no matching declaration.
   *
   * "granted-undeclared" is a claim that a permission SHOULD have been declared
   * and was not. That only means something when a declaration surface was
   * actually read: a managed identity has no app registration at all, and the
   * service-principal view does not read one even when it exists. Flagging
   * those as drift would put an amber warning on every row of every managed
   * identity, which is the normal and only possible state for one.
   */
  const undeclaredStatus: ManagedApiPermission["status"] =
    input.declared === null ? "granted" : "granted-undeclared";

  // 1. Declarations — what the app says it needs. Grants nothing on its own.
  for (const entry of input.declared ?? []) {
    const catalog = index.get(entry.resourceAppId);
    for (const access of entry.resourceAccess) {
      const type: PermissionType = access.type === "Role" ? "Application" : "Delegated";
      const def = definitionById(catalog, access.id, type);
      // An unresolvable id keeps its row showing the raw GUID: dropping it
      // would read as "this permission was never declared".
      const name = def?.name ?? access.id;
      const key = permissionKey(entry.resourceAppId, type, access.id);
      rows.set(key, {
        key,
        resourceAppId: entry.resourceAppId,
        resourceId: catalog?.id ?? null,
        resourceDisplayName: catalog?.displayName ?? entry.resourceAppId,
        permissionId: access.id,
        name,
        type,
        description: def?.description ?? null,
        status: "configured",
        tier: tierForPermission(entry.resourceAppId, { id: access.id, name }, type),
        principalConsentCount: 0,
      });
    }
  }

  // 2. Application permission grants — effective, with no signed-in user.
  for (const assignment of input.appRoleAssignments) {
    const catalog = index.get(assignment.resourceId);
    const isNoRole = assignment.appRoleId === NO_ROLE_ID;
    const def = isNoRole
      ? undefined
      : definitionById(catalog, assignment.appRoleId, "Application");
    const name = isNoRole ? NO_ROLE_LABEL : (def?.name ?? assignment.appRoleId);
    const resourceAppId = catalog?.appId ?? null;
    const key = permissionKey(resourceAppId, "Application", assignment.appRoleId);

    const declared = rows.get(key);
    if (declared) {
      // Declared AND consented — the only fully-in-effect state.
      declared.status = "granted";
      declared.assignmentId = assignment.id;
      continue;
    }
    rows.set(key, {
      key,
      resourceAppId,
      resourceId: assignment.resourceId,
      resourceDisplayName:
        catalog?.displayName ?? assignment.resourceDisplayName ?? assignment.resourceId,
      permissionId: assignment.appRoleId,
      name,
      type: "Application",
      description: def?.description ?? null,
      status: undeclaredStatus,
      tier: tierForPermission(resourceAppId, { id: assignment.appRoleId, name }, "Application"),
      assignmentId: assignment.id,
      principalConsentCount: 0,
    });
  }

  // 3. Delegated grants. Graph emits one grant object per (client, resource,
  //    user), so per-user consents are counted rather than listed — one client
  //    can hold hundreds and a list of bare object ids answers nothing.
  interface PrincipalConsent {
    grantIds: Set<string>;
    resourceAppId: string | null;
    resourceId: string;
    resourceDisplayName: string;
    permissionId: string;
    name: string;
    description: string | null;
  }
  const principalConsents = new Map<string, PrincipalConsent>();

  for (const grant of input.delegatedGrants) {
    const catalog = index.get(grant.resourceId);
    const resourceAppId = catalog?.appId ?? null;
    const isTenantWide = grant.consentType === "AllPrincipals";

    for (const name of splitScopes(grant.scope)) {
      const def = delegatedDefinitionByName(catalog, name);
      // Delegated grants carry the NAME; the GUID only exists if the catalog
      // resolved. An empty permissionId is honest — the row is still complete
      // enough to display and to revoke, which works by name.
      const key = permissionKey(resourceAppId, "Delegated", def?.id ?? name);

      if (!isTenantWide) {
        // Per-user consent: counted onto the row, never one row per user.
        const seen = principalConsents.get(key) ?? {
          grantIds: new Set<string>(),
          resourceAppId,
          resourceId: grant.resourceId,
          resourceDisplayName: catalog?.displayName ?? grant.resourceId,
          permissionId: def?.id ?? "",
          name,
          description: def?.description ?? null,
        };
        seen.grantIds.add(grant.id);
        principalConsents.set(key, seen);
        continue;
      }

      const declared = rows.get(key);
      if (declared) {
        declared.status = "granted";
        declared.grantId = grant.id;
        continue;
      }
      rows.set(key, {
        key,
        resourceAppId,
        resourceId: grant.resourceId,
        resourceDisplayName: catalog?.displayName ?? grant.resourceId,
        permissionId: def?.id ?? "",
        name,
        type: "Delegated",
        description: def?.description ?? null,
        status: undeclaredStatus,
        tier: null,
        grantId: grant.id,
        principalConsentCount: 0,
      });
    }
  }

  // Per-user counts attach to whichever row now exists for that permission.
  // A permission consented ONLY per-user still gets a row: that access is real
  // and invisible everywhere else in IDemFlow. It carries no `grantId`, so the
  // UI cannot offer a tenant-wide revoke that would do nothing.
  for (const [key, consent] of principalConsents) {
    const row = rows.get(key);
    if (row) {
      row.principalConsentCount = consent.grantIds.size;
      continue;
    }
    rows.set(key, {
      key,
      resourceAppId: consent.resourceAppId,
      resourceId: consent.resourceId,
      resourceDisplayName: consent.resourceDisplayName,
      permissionId: consent.permissionId,
      name: consent.name,
      type: "Delegated",
      description: consent.description,
      status: undeclaredStatus,
      tier: null,
      principalConsentCount: consent.grantIds.size,
    });
  }

  return [...rows.values()].sort(compareRows);
}

/**
 * Group by resource, then show application permissions before delegated ones
 * (application permissions are the unbounded kind and belong at the top), then
 * alphabetically.
 */
function compareRows(a: ManagedApiPermission, b: ManagedApiPermission): number {
  const byResource = a.resourceDisplayName.localeCompare(b.resourceDisplayName);
  if (byResource !== 0) return byResource;
  if (a.type !== b.type) return a.type === "Application" ? -1 : 1;
  return a.name.localeCompare(b.name);
}

// ── requiredResourceAccess builders ─────────────────────────────────────

/**
 * Rebuild the FULL `requiredResourceAccess` collection with permissions added
 * and removed.
 *
 * Returns the complete collection because that is what Graph's PATCH demands —
 * it replaces the property wholesale. `current` must be the live value read in
 * the same handler as the write.
 */
export function buildRequiredResourceAccess(
  current: readonly GraphRequiredResourceAccess[],
  add: readonly PermissionRef[],
  remove: readonly PermissionRef[],
): GraphRequiredResourceAccess[] {
  // Deep copy so the caller's live-read value is never mutated in place.
  const next: GraphRequiredResourceAccess[] = current.map((entry) => ({
    resourceAppId: entry.resourceAppId,
    resourceAccess: entry.resourceAccess.map((a) => ({ ...a })),
  }));

  for (const ref of remove) {
    const entry = next.find((e) => e.resourceAppId === ref.resourceAppId);
    if (!entry) continue;
    entry.resourceAccess = entry.resourceAccess.filter(
      (a) => !(a.id === ref.permissionId && a.type === graphAccessType(ref.type)),
    );
  }

  for (const ref of add) {
    let entry = next.find((e) => e.resourceAppId === ref.resourceAppId);
    if (!entry) {
      entry = { resourceAppId: ref.resourceAppId, resourceAccess: [] };
      next.push(entry);
    }
    const type = graphAccessType(ref.type);
    // Adding twice is a no-op rather than a duplicate entry — Graph would
    // accept the duplicate and the app would then show the permission twice.
    const exists = entry.resourceAccess.some((a) => a.id === ref.permissionId && a.type === type);
    if (!exists) entry.resourceAccess.push({ id: ref.permissionId, type });
  }

  // Drop resource blocks that no longer declare anything. An empty
  // `resourceAccess` array is meaningless and Graph's tolerance of one is not
  // worth depending on.
  return next.filter((entry) => entry.resourceAccess.length > 0);
}

/** Our permission type in Graph's own spelling. */
function graphAccessType(type: PermissionType): "Role" | "Scope" {
  return type === "Application" ? "Role" : "Scope";
}

// ── oauth2PermissionGrant scope-string helpers ──────────────────────────

/** Split a grant's `scope` into permission names, tolerating sloppy whitespace. */
export function splitScopes(scope: string | null | undefined): string[] {
  return (scope ?? "").trim().split(/\s+/).filter(Boolean);
}

/** Join names back into the single space-separated string Graph stores. */
function joinScopes(names: readonly string[]): string {
  return names.join(" ");
}

/**
 * Add permission names to a grant's scope string, preserving existing order and
 * ignoring duplicates.
 */
export function addScopes(scope: string, names: readonly string[]): string {
  const current = splitScopes(scope);
  const seen = new Set(current);
  for (const name of names) {
    if (!seen.has(name)) {
      current.push(name);
      seen.add(name);
    }
  }
  return joinScopes(current);
}

/**
 * Remove permission names from a grant's scope string.
 *
 * Matches WHOLE tokens only. A substring replace would turn
 * "Mail.ReadWrite Mail.Read" minus "Mail.Read" into "Write" — a corrupted
 * grant that still looks plausible. An empty result means the grant object
 * itself should be deleted rather than patched to an empty scope.
 */
export function removeScopes(scope: string, names: readonly string[]): string {
  const drop = new Set(names);
  return joinScopes(splitScopes(scope).filter((name) => !drop.has(name)));
}

// ── Change planning ─────────────────────────────────────────────────────

/** Turn a row back into the identity the write path needs. */
export function toPermissionRef(row: ManagedApiPermission): PermissionRef {
  return {
    resourceAppId: row.resourceAppId ?? "",
    resourceId: row.resourceId,
    resourceDisplayName: row.resourceDisplayName,
    permissionId: row.permissionId,
    name: row.name,
    type: row.type,
  };
}

/**
 * Build the ordered operation list for granting admin consent to a set of rows.
 *
 * Ordering is not cosmetic: the service principal must exist before anything
 * can be assigned to it, and a permission should be declared before it is
 * granted so the app registration never shows a grant it does not admit to.
 *
 * Delegated permissions collapse to ONE operation per resource because Entra
 * stores one grant object per (client, resource, consentType); issuing one
 * call per permission would be several rewrites racing over one string.
 */
export function buildConsentPlan(
  rows: readonly ManagedApiPermission[],
  options: { appId: string; hasServicePrincipal: boolean },
): PermissionOperation[] {
  const operations: PermissionOperation[] = [];
  // Only rows that are not already granted — re-granting is a no-op that
  // would still cost a call and could 409.
  const pending = rows.filter((r) => r.status === "configured");
  if (pending.length === 0) return operations;

  if (!options.hasServicePrincipal) {
    operations.push({ kind: "create-service-principal", appId: options.appId });
  }

  operations.push(...planGrants(pending.map(toPermissionRef)));

  return operations;
}

/**
 * Turn permissions into the operations that GRANT them.
 *
 * Application permissions are one appRoleAssignment each; delegated ones
 * collapse to a single operation per resource, because Entra stores one grant
 * object per (client, resource, consentType) whose scope is a single
 * space-separated string. Shared by the "grant consent for all" plan and by
 * the direct grant path on a service principal, so the two cannot disagree
 * about that grouping.
 */
export function planGrants(refs: readonly PermissionRef[]): PermissionOperation[] {
  const operations: PermissionOperation[] = [];

  for (const ref of refs.filter((r) => r.type === "Application")) {
    operations.push({ kind: "grant-app-role", permission: ref });
  }

  const delegatedByResource = new Map<string, PermissionRef[]>();
  for (const ref of refs.filter((r) => r.type === "Delegated")) {
    if (!ref.resourceId) continue; // cannot grant against an API absent from the tenant
    const list = delegatedByResource.get(ref.resourceId) ?? [];
    list.push(ref);
    delegatedByResource.set(ref.resourceId, list);
  }
  for (const [resourceId, group] of delegatedByResource) {
    operations.push({
      kind: "grant-delegated",
      resourceId,
      resourceDisplayName: group[0].resourceDisplayName,
      permissions: group,
    });
  }

  return operations;
}

/**
 * One-line description of what an operation will do, in the admin's language.
 *
 * Lives here rather than in the dialog so the confirmation text is unit-tested
 * alongside the plan that produces it — a preview that misdescribes the write
 * is worse than no preview.
 */
export function describeOperation(operation: PermissionOperation): string {
  switch (operation.kind) {
    case "create-service-principal":
      return "Create the enterprise application (no permission can be granted without it)";
    case "update-declaration": {
      const parts: string[] = [];
      if (operation.add.length > 0) {
        parts.push(`declare ${operation.add.map((p) => p.name).join(", ")}`);
      }
      if (operation.remove.length > 0) {
        parts.push(`remove the declaration of ${operation.remove.map((p) => p.name).join(", ")}`);
      }
      return `Update the app registration: ${parts.join("; ")}`;
    }
    case "grant-app-role":
      return `Grant ${operation.permission.name} (application permission) on ${operation.permission.resourceDisplayName}`;
    case "revoke-app-role":
      return `Revoke ${operation.permission.name} (application permission) on ${operation.permission.resourceDisplayName}`;
    case "grant-delegated":
      return `Grant admin consent for ${operation.permissions.map((p) => p.name).join(", ")} (delegated) on ${operation.resourceDisplayName}`;
    case "revoke-delegated":
      return `Revoke admin consent for ${operation.permissions.map((p) => p.name).join(", ")} (delegated) on ${operation.resourceDisplayName}`;
  }
}

// ── Error mapping ───────────────────────────────────────────────────────

/**
 * Message for a failure while changing permissions or consent.
 *
 * WHY NOT just getErrorMessage: the shared map answers
 * `Authorization_RequestDenied` with "check that the required API permissions
 * are granted with admin consent" (lib/errors.ts). On this surface that advice
 * is circular — granting consent is the action that just failed — and the real
 * cause is almost always the signed-in admin's directory role. The role-vs-
 * consent 403 split that `isRoleRestrictionError` handles does NOT apply here
 * either: it keys on `Authentication_RequestFromUnsupportedUserRole`, which
 * this endpoint does not return.
 *
 * Returns null when the error is not one this feature can explain better than
 * the shared mapper, so callers fall back to `getErrorMessage`.
 */
export function mapConsentError(error: unknown): string | null {
  if (!(error instanceof GraphApiError)) return null;
  const code = error.body?.error?.code ?? "";

  if (code === "Authorization_RequestDenied" || error.status === 403) {
    return (
      "You are not allowed to change these permissions. This is usually the " +
      "signed-in account's directory role rather than a missing consent for " +
      "IDemFlow — granting API permissions needs Application Administrator or " +
      "Cloud Application Administrator, and granting privileged Microsoft Graph " +
      "application permissions may need Privileged Role Administrator or Global " +
      "Administrator. Activate the role in PIM and try again."
    );
  }
  if (error.status === 404) {
    return (
      "The object was not found. If the enterprise application was just " +
      "created, Entra may not have finished replicating it — wait a moment and " +
      "try again."
    );
  }
  return null;
}
