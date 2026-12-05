import { useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { GROUP_WRITE_SCOPES } from "@/config/authConfig";
import { useSettings } from "@/contexts/SettingsContext";
import type { DirectoryGroup, CreateGroupPayload } from "@/types/group";

interface GroupActionsResult {
  /** Create a new security group — returns the created group */
  createGroup: (payload: CreateGroupPayload) => Promise<DirectoryGroup>;
  /** Delete a group by ID. Pass isRoleAssignable so the extra directory-role
   *  scope is requested — omitting it 403s on role-assignable groups. */
  deleteGroup: (id: string, isRoleAssignable?: boolean) => Promise<void>;
  /** Update a group's description (empty string clears it) */
  updateDescription: (
    id: string,
    description: string,
    isRoleAssignable: boolean
  ) => Promise<void>;
}

/**
 * Hook for group write operations (create, delete).
 * Separated from useGroups to keep read/write concerns independent
 * and to only request write scopes when mutations are needed.
 *
 * Note: Creating role-assignable groups requires the Privileged Role
 * Administrator or Global Administrator directory role in addition
 * to the Graph API permission.
 */
export function useGroupActions(): GroupActionsResult {
  const graphFetch = useGraphFetch();
  const { configHold } = useSettings();

  /** Create a new security group. Refuses while the instance's naming
   *  convention is unread: the name was validated against the shipped default. */
  const createGroup = useCallback(
    async (payload: CreateGroupPayload): Promise<DirectoryGroup> => {
      if (configHold) throw new Error(configHold);
      const response = await graphFetch("/groups", {
        method: "POST",
        body: JSON.stringify(payload),
        scopes: GROUP_WRITE_SCOPES,
      });
      return response.json();
    },
    [graphFetch, configHold]
  );

  /** Delete a group by ID. Deleting a role-assignable group needs the same
   *  escalation as writing to one — RoleManagement.ReadWrite.Directory plus a
   *  Privileged Role Administrator / Global Administrator role. Without it
   *  Graph answers 403 on exactly the T0/T1 groups that matter most. */
  const deleteGroup = useCallback(
    async (id: string, isRoleAssignable = false): Promise<void> => {
      await graphFetch(`/groups/${id}`, {
        method: "DELETE",
        scopes: isRoleAssignable
          ? [...GROUP_WRITE_SCOPES, "RoleManagement.ReadWrite.Directory"]
          : GROUP_WRITE_SCOPES,
      });
    },
    [graphFetch]
  );

  /** Update a group's description. Writes to role-assignable groups
   *  additionally require RoleManagement.ReadWrite.Directory (and a
   *  Privileged Role Administrator / Global Administrator role). */
  const updateDescription = useCallback(
    async (
      id: string,
      description: string,
      isRoleAssignable: boolean
    ): Promise<void> => {
      await graphFetch(`/groups/${id}`, {
        method: "PATCH",
        scopes: isRoleAssignable
          ? [...GROUP_WRITE_SCOPES, "RoleManagement.ReadWrite.Directory"]
          : GROUP_WRITE_SCOPES,
        // Graph clears the property on null; an empty string is rejected
        body: JSON.stringify({ description: description.trim() || null }),
      });
    },
    [graphFetch]
  );

  return { createGroup, deleteGroup, updateDescription };
}
