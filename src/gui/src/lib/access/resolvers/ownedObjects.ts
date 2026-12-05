/**
 * Ownership resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch and returns rows. The pure projection of raw
 * directory objects into OwnedObject rows lives in `lib/access/ownedObjects.ts`,
 * and the tier classification in `lib/access/appPrivilege.ts`.
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { APP_READ_SCOPES, DIRECTORY_ROLE_READ_SCOPES } from "@/config/authConfig";
import { mapOwnedObjects } from "@/lib/access/ownedObjects";
import type { RawOwnedObject } from "@/lib/access/ownedObjects";
import { tierForPrivileges } from "@/lib/access/appPrivilege";
import type { ClassifiedRole } from "@/lib/access/appPrivilege";
import { buildAppRoleLookup, fetchResourceInfo } from "@/hooks/useEnterpriseApps";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import type { RawRoleAssignment } from "@/lib/access/resolvers/entra";
import { principalPath } from "@/lib/access/principal";
import type { AccessPrincipal, OwnedObject } from "@/types/access";

/** Beta base URL — graphFetch forwards absolute URLs untouched. */
const GRAPH_BETA = "https://graph.microsoft.com/beta";

/** appRoleAssignment as returned by Graph — both fields are GUIDs. */
interface RawAppRoleAssignment {
  appRoleId: string;
  resourceId: string;
}

/**
 * Resolve every directory object a principal OWNS: app registrations, service
 * principals, groups and — for users — devices.
 *
 * Direction matters: the app-registration and enterprise-app pages ask "who
 * owns this resource?" once per resource (`fetchOwnersBatched`). Here the
 * question is reversed, and Graph answers it from navigations on the principal
 * — a handful of paged reads regardless of how many objects the tenant holds.
 *
 * Two navigations, not one. The OData casts on `ownedObjects` filter
 * server-side (an uncast read also returns tokenLifetimePolicy), but devices
 * are not part of that collection at all: the microsoft.graph.device cast is
 * rejected with 400 Request_UnsupportedQuery, so devices come from the
 * dedicated `ownedDevices` navigation. Both halves are pinned in
 * tests/integration/user-access.int.test.ts.
 *
 * `ownedDevices` is a user-only navigation — a service principal cannot
 * register a device — so that read is skipped rather than left to 400.
 * Everything else applies unchanged: service principals CAN own applications
 * and groups, and owning an app is the same escalation path there as for a
 * user.
 */
export async function resolveOwnedObjects(
  graphFetch: GraphFetchFn,
  principal: AccessPrincipal,
): Promise<{ owned: OwnedObject[]; groups: RawOwnedObject[] }> {
  const base = principalPath(principal.kind);
  // The application and service-principal reads go to BETA: `isDisabled` — the
  // only source of an app registration's enabled/disabled state — is not
  // exposed on v1.0 /applications. The remaining reads stay on v1.0.
  const read = (path: string, select: string, beta = false) =>
    fetchAllPages<RawOwnedObject>(
      graphFetch,
      `${beta ? GRAPH_BETA : ""}/${base}/${principal.id}/${path}?$select=${select}&$top=999`,
      APP_READ_SCOPES,
    );

  const [appRegistration, servicePrincipal, group, device] = await Promise.all([
    read(
      "ownedObjects/microsoft.graph.application",
      "id,appId,displayName,isDisabled,notes",
      true,
    ),
    read(
      "ownedObjects/microsoft.graph.servicePrincipal",
      "id,appId,displayName,servicePrincipalType,accountEnabled,notes",
      true,
    ),
    read(
      "ownedObjects/microsoft.graph.group",
      "id,displayName,securityEnabled,groupTypes,isAssignableToRole",
    ),
    principal.kind === "user"
      ? read(
          "ownedDevices",
          "id,displayName,operatingSystem,trustType,accountEnabled",
        )
      : Promise.resolve<RawOwnedObject[]>([]),
  ]);

  const owned = mapOwnedObjects({
    appRegistration,
    servicePrincipal,
    group,
    device,
  });

  await annotateAppPrivilege(graphFetch, owned);
  // The raw groups go back out too: the SharePoint plane needs their
  // groupTypes, which mapOwnedObjects renders down to a display label. Handing
  // them over costs nothing and avoids reading the same collection twice.
  return { owned, groups: group };
}

/**
 * Annotate every owned application and service principal with the tier of what
 * its underlying principal may DO, in place.
 *
 * This is the point of the ownership plane: owning an app registration means
 * being able to add credentials and authenticate as its service principal, so
 * the risk is the principal's directory roles and application permissions —
 * not the ownership edge itself.
 *
 * Best-effort per object: one app whose permissions cannot be read leaves that
 * row's tier unknown (undefined) rather than failing the whole plane — never
 * "nothing privileged", which a failed read cannot prove.
 */
async function annotateAppPrivilege(
  graphFetch: GraphFetchFn,
  owned: OwnedObject[],
): Promise<void> {
  const appish = owned.filter(
    (o) => o.kind === "appRegistration" || o.kind === "servicePrincipal",
  );
  if (appish.length === 0) return;

  // An owned app registration and an owned service principal share one appId
  // and one underlying principal, so resolve the SP object id per appId and
  // classify each principal once.
  const spIdByAppId = new Map<string, string>();
  for (const o of owned) {
    if (o.kind === "servicePrincipal" && o.appId)
      spIdByAppId.set(o.appId, o.objectId);
  }

  // App registrations whose service principal the user does NOT own still have
  // one in the tenant — look those up in batches. 15 per $filter keeps the URL
  // well under Graph's request-line limit, matching useAppLookupByAppIds.
  const missing = [
    ...new Set(
      appish
        .filter((o) => o.appId && !spIdByAppId.has(o.appId))
        .map((o) => o.appId as string),
    ),
  ];
  const unreadableAppIds = new Set<string>();
  for (let i = 0; i < missing.length; i += 15) {
    const slice = missing.slice(i, i + 15);
    const filter = slice.map((id) => `appId eq '${id}'`).join(" or ");
    try {
      const body = (await (
        await graphFetch(
          `/servicePrincipals?$filter=${encodeURIComponent(filter)}&$select=id,appId&$top=15`,
          { scopes: APP_READ_SCOPES },
        )
      ).json()) as { value: { id: string; appId: string }[] };
      for (const sp of body.value ?? []) spIdByAppId.set(sp.appId, sp.id);
    } catch {
      // Those rows stay unknown rather than sinking the plane.
      for (const id of slice) unreadableAppIds.add(id);
    }
  }

  // Read app-role assignments and directory roles per principal, 20 at a time.
  const spIds = [...new Set(spIdByAppId.values())];
  const permissionsBySp = new Map<string, RawAppRoleAssignment[]>();
  const rolesBySp = new Map<string, ClassifiedRole[]>();
  const resourceIds = new Set<string>();

  for (let i = 0; i < spIds.length; i += 20) {
    const batch = spIds.slice(i, i + 20);
    await Promise.all(
      batch.map(async (spId) => {
        try {
          const [assignments, roles] = await Promise.all([
            graphFetch(
              `/servicePrincipals/${spId}/appRoleAssignments?$select=appRoleId,resourceId`,
              { scopes: APP_READ_SCOPES },
            ).then((r) => r.json()),
            graphFetch(
              `/roleManagement/directory/roleAssignments?$filter=principalId eq '${spId}'&$expand=roleDefinition`,
              { scopes: DIRECTORY_ROLE_READ_SCOPES },
            ).then((r) => r.json()),
          ]);
          const list = (assignments.value ?? []) as RawAppRoleAssignment[];
          permissionsBySp.set(spId, list);
          for (const a of list) resourceIds.add(a.resourceId);
          rolesBySp.set(
            spId,
            ((roles.value ?? []) as RawRoleAssignment[]).map((r) => ({
              name: r.roleDefinition?.displayName ?? r.roleDefinitionId,
              tier: entraRoleTier(r.roleDefinitionId),
            })),
          );
        } catch {
          // Unreadable principal — its tier stays unknown.
        }
      }),
    );
  }

  // appRoleId is only unique within its resource, so names resolve per resource;
  // the resource's client id decides whether a permission is Microsoft Graph's.
  const [appRoleLookup, resourceById] = await Promise.all([
    buildAppRoleLookup(graphFetch, resourceIds),
    fetchResourceInfo(graphFetch, resourceIds),
  ]);

  for (const o of appish) {
    if (!o.appId || unreadableAppIds.has(o.appId)) continue;
    const spId = spIdByAppId.get(o.appId);
    // No service principal in this tenant: the app holds nothing here. One
    // whose reads failed has no entry and stays unknown.
    const held = spId ? permissionsBySp.get(spId) : [];
    if (!held) continue;
    const permissions = held.map((a) => ({
      resourceAppId: resourceById.get(a.resourceId)?.appId,
      id: a.appRoleId,
      name: appRoleLookup.get(a.resourceId)?.get(a.appRoleId) ?? a.appRoleId,
    }));
    const verdict = tierForPrivileges(permissions, spId ? (rolesBySp.get(spId) ?? []) : []);
    o.privilegeTier = verdict.tier;
    o.privilegeReasons = verdict.reasons;
  }
}
