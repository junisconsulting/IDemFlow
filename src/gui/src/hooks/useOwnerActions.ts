import { useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { getErrorMessage } from "@/lib/errors";

/** Which directory object type the owner applies to */
export type OwnedResourceType = "application" | "servicePrincipal" | "group";

/** Map a resource type to the matching Graph API collection endpoint */
function collectionFor(type: OwnedResourceType): string {
  if (type === "application") return "applications";
  if (type === "servicePrincipal") return "servicePrincipals";
  return "groups";
}

/** Least-privilege write scopes per resource type */
function scopesFor(type: OwnedResourceType): string[] {
  return type === "group"
    ? ["Group.ReadWrite.All"]
    : ["Application.ReadWrite.All", "Directory.Read.All"];
}

/**
 * Hook for adding and removing owners on app registrations, enterprise
 * applications (service principals), and groups.
 *
 * All three resource types use the same `/owners/$ref` collection
 * navigation endpoint, so the add/remove logic is unified behind a
 * `resourceType` parameter. Mutations throw a user-friendly message on
 * error so callers can surface them via toast notifications without
 * mapping the raw Graph API error themselves.
 *
 * `extraScopes` covers resource-specific escalations: owner changes on
 * ROLE-ASSIGNABLE groups additionally require
 * "RoleManagement.ReadWrite.Directory" — pass it there, never by default.
 */
export function useOwnerActions() {
  const graphFetch = useGraphFetch();

  /** Add a user as an owner of an application, service principal, or group */
  const addOwner = useCallback(
    async (
      resourceType: OwnedResourceType,
      resourceId: string,
      userObjectId: string,
      extraScopes: string[] = []
    ): Promise<void> => {
      try {
        await graphFetch(
          `/${collectionFor(resourceType)}/${resourceId}/owners/$ref`,
          {
            method: "POST",
            scopes: [...scopesFor(resourceType), ...extraScopes],
            body: JSON.stringify({
              "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${userObjectId}`,
            }),
          }
        );
      } catch (err) {
        throw new Error(getErrorMessage(err));
      }
    },
    [graphFetch]
  );

  /** Remove an owner from an application, service principal, or group */
  const removeOwner = useCallback(
    async (
      resourceType: OwnedResourceType,
      resourceId: string,
      ownerId: string,
      extraScopes: string[] = []
    ): Promise<void> => {
      try {
        await graphFetch(
          `/${collectionFor(resourceType)}/${resourceId}/owners/${ownerId}/$ref`,
          {
            method: "DELETE",
            scopes: [...scopesFor(resourceType), ...extraScopes],
          }
        );
      } catch (err) {
        throw new Error(getErrorMessage(err));
      }
    },
    [graphFetch]
  );

  return { addOwner, removeOwner };
}
