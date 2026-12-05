/**
 * Reads what a resource API publishes: its application permissions (appRoles)
 * and its delegated permissions (oauth2PermissionScopes).
 *
 * IMPURE — takes a GraphFetch. The pure rules that consume the result live in
 * apiPermissions.ts, per the resolver convention.
 *
 * Every permission in Entra is a GUID that only the publishing service
 * principal can translate into a name, so this read is the prerequisite for
 * showing an admin anything legible AND for offering a permission to add: the
 * picker must only ever offer ids read from the resource itself, never a typed
 * one. A resource that cannot be read degrades to raw GUIDs rather than
 * sinking the sheet — an unreadable name is a cosmetic loss, a missing row
 * reads as "this permission was never granted".
 */

import { runPool } from "@/lib/concurrency/runPool";
import { APP_READ_SCOPES } from "@/config/authConfig";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { ApiPermissionDefinition, ResourceApiCatalog } from "@/types/apiPermission";

/** Raw appRole as Graph returns it. */
interface GraphAppRole {
  id: string;
  value: string | null;
  displayName: string | null;
  description: string | null;
  isEnabled: boolean;
  allowedMemberTypes: string[];
}

/** Raw oauth2PermissionScope as Graph returns it. */
interface GraphOauth2PermissionScope {
  id: string;
  value: string | null;
  adminConsentDisplayName: string | null;
  adminConsentDescription: string | null;
  isEnabled: boolean;
}

interface GraphResourceServicePrincipal {
  id: string;
  appId: string;
  displayName: string;
  appRoles?: GraphAppRole[];
  oauth2PermissionScopes?: GraphOauth2PermissionScope[];
}

const CATALOG_SELECT = "id,appId,displayName,appRoles,oauth2PermissionScopes";

/**
 * Project the raw service principal into a catalog.
 *
 * Disabled permissions are filtered out — Entra keeps them on the object after
 * a publisher retires them, and offering one to add would produce a grant that
 * cannot be consented. App roles are additionally narrowed to those an
 * application may hold: `allowedMemberTypes` also carries "User" for roles that
 * are assigned to people, and those are not API permissions at all.
 */
function projectCatalog(sp: GraphResourceServicePrincipal): ResourceApiCatalog {
  const appRoles: ApiPermissionDefinition[] = (sp.appRoles ?? [])
    .filter((r) => r.isEnabled && r.allowedMemberTypes.includes("Application") && r.value)
    .map((r) => ({
      id: r.id,
      name: r.value!,
      displayName: r.displayName,
      description: r.description,
    }));

  const delegatedScopes: ApiPermissionDefinition[] = (sp.oauth2PermissionScopes ?? [])
    .filter((s) => s.isEnabled && s.value)
    .map((s) => ({
      id: s.id,
      name: s.value!,
      displayName: s.adminConsentDisplayName,
      description: s.adminConsentDescription,
    }));

  return {
    id: sp.id,
    appId: sp.appId,
    displayName: sp.displayName,
    appRoles,
    delegatedScopes,
  };
}

/** Read one resource API by its client id. Returns null when it has no service principal here. */
export async function fetchCatalogByAppId(
  graphFetch: GraphFetch,
  appId: string,
): Promise<ResourceApiCatalog | null> {
  const response = await graphFetch(
    `/servicePrincipals?$filter=appId eq '${appId}'&$select=${CATALOG_SELECT}&$top=1`,
    { scopes: APP_READ_SCOPES },
  );
  const data: { value: GraphResourceServicePrincipal[] } = await response.json();
  const sp = data.value[0];
  return sp ? projectCatalog(sp) : null;
}

/** Read one resource API by its service principal object id. */
async function fetchCatalogByObjectId(
  graphFetch: GraphFetch,
  objectId: string,
): Promise<ResourceApiCatalog | null> {
  const response = await graphFetch(
    `/servicePrincipals/${objectId}?$select=${CATALOG_SELECT}`,
    { scopes: APP_READ_SCOPES },
  );
  const sp: GraphResourceServicePrincipal = await response.json();
  return sp?.id ? projectCatalog(sp) : null;
}

/**
 * Read every resource API referenced by an object's permissions.
 *
 * Declarations name a resource by CLIENT id while grants name it by OBJECT id,
 * so both sets are resolved and returned together — the merge indexes the
 * result under both keys. Ids that resolve to the same service principal
 * collapse naturally, since the catalog carries both of its own ids.
 *
 * Best-effort per resource: one unreadable API must not blank the others.
 */
export async function fetchResourceApiCatalogs(
  graphFetch: GraphFetch,
  appIds: ReadonlySet<string>,
  objectIds: ReadonlySet<string>,
): Promise<ResourceApiCatalog[]> {
  const byAppId = [...appIds].map((id) => ({ id, kind: "appId" as const }));
  // Skip object ids already covered by an appId lookup only after the fact —
  // the mapping between the two is exactly what this function resolves.
  const byObjectId = [...objectIds].map((id) => ({ id, kind: "objectId" as const }));
  const targets = [...byAppId, ...byObjectId];

  const catalogs: ResourceApiCatalog[] = [];
  const seen = new Set<string>();

  // 20 in flight — the same width the app list pages use for their per-object
  // fan-outs, and well inside Graph's per-tenant budget.
  await runPool(targets, 20, async (target) => {
    try {
      const catalog =
        target.kind === "appId"
          ? await fetchCatalogByAppId(graphFetch, target.id)
          : await fetchCatalogByObjectId(graphFetch, target.id);
      if (catalog && !seen.has(catalog.id)) {
        seen.add(catalog.id);
        catalogs.push(catalog);
      }
    } catch {
      // Degrade to raw GUIDs for this one API rather than failing the sheet.
    }
  });

  return catalogs;
}
