import { useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { ADMIN_ACCOUNT_WRITE_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { fetchAllPages } from "@/lib/graphHelpers";
import { planSponsorReplace } from "@/lib/users/sponsorReplace";

/**
 * Hook for assigning and removing the Manager and Sponsor references on a
 * cloud user.
 *
 * Graph API endpoints:
 *   - Manager is a single reference:
 *       PUT    /users/{id}/manager/$ref
 *       DELETE /users/{id}/manager/$ref
 *   - Sponsor is a collection navigation property:
 *       POST   /users/{id}/sponsors/$ref
 *       DELETE /users/{id}/sponsors/{sponsorId}/$ref
 *
 * IDemFlow keeps one sponsor per guest, although Entra allows several: a new
 * sponsor replaces the existing ones — but only the ones the admin was shown
 * (see planSponsorReplace). All mutations require User.ReadWrite.All.
 */
export function useUserReferenceActions() {
  const graphFetch = useGraphFetch();

  /** Assign a manager to a user (replaces any existing manager) */
  const setManager = useCallback(
    async (targetUserId: string, managerUserId: string): Promise<void> => {
      try {
        await graphFetch(`/users/${targetUserId}/manager/$ref`, {
          method: "PUT",
          scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
          body: JSON.stringify({
            "@odata.id": `https://graph.microsoft.com/v1.0/users/${managerUserId}`,
          }),
        });
      } catch (err) {
        throw new Error(getErrorMessage(err));
      }
    },
    [graphFetch]
  );

  /** Remove the manager reference from a user */
  const removeManager = useCallback(
    async (targetUserId: string): Promise<void> => {
      try {
        await graphFetch(`/users/${targetUserId}/manager/$ref`, {
          method: "DELETE",
          scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
        });
      } catch (err) {
        throw new Error(getErrorMessage(err));
      }
    },
    [graphFetch]
  );

  /**
   * Make `newSponsorId` the guest's only sponsor. The sponsor list is read
   * fresh from Graph and planned against `shownSponsorIds` — the sponsors the
   * admin saw and confirmed — so a sponsor added elsewhere since the list
   * loaded aborts the replacement instead of being deleted unseen. The new
   * sponsor is added BEFORE the old ones are removed: a failure part-way then
   * leaves an extra sponsor behind, never a guest without one.
   */
  const setSponsor = useCallback(
    async (
      targetUserId: string,
      newSponsorId: string,
      shownSponsorIds: readonly string[]
    ): Promise<void> => {
      try {
        // Every page: the guard is only sound over the complete list
        const live = await fetchAllPages<{ id: string }>(
          graphFetch,
          `/users/${targetUserId}/sponsors?$select=id`,
          ADMIN_ACCOUNT_WRITE_SCOPES
        );
        const liveIds = live.map((s) => s.id);
        const plan = planSponsorReplace(liveIds, shownSponsorIds, newSponsorId);
        if (!plan) {
          throw new Error(
            "This guest's sponsors changed since the list was loaded — nothing was changed. Refresh the page and try again."
          );
        }
        if (plan.add) {
          await graphFetch(`/users/${targetUserId}/sponsors/$ref`, {
            method: "POST",
            scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
            body: JSON.stringify({
              "@odata.id": `https://graph.microsoft.com/v1.0/users/${newSponsorId}`,
            }),
          });
        }
        for (const sponsorId of plan.remove) {
          try {
            await graphFetch(
              `/users/${targetUserId}/sponsors/${sponsorId}/$ref`,
              { method: "DELETE", scopes: ADMIN_ACCOUNT_WRITE_SCOPES }
            );
          } catch (err) {
            // The new sponsor is already in place — say so, or the admin
            // reads the error as "nothing changed"
            throw new Error(
              `The new sponsor is set, but a previous sponsor could not be removed: ${getErrorMessage(err)} Refresh the page to see the current sponsors.`
            );
          }
        }
      } catch (err) {
        throw new Error(getErrorMessage(err));
      }
    },
    [graphFetch]
  );

  /** Remove a specific sponsor from a user's sponsor collection */
  const removeSponsor = useCallback(
    async (targetUserId: string, sponsorId: string): Promise<void> => {
      try {
        await graphFetch(
          `/users/${targetUserId}/sponsors/${sponsorId}/$ref`,
          { method: "DELETE", scopes: ADMIN_ACCOUNT_WRITE_SCOPES }
        );
      } catch (err) {
        throw new Error(getErrorMessage(err));
      }
    },
    [graphFetch]
  );

  return { setManager, removeManager, setSponsor, removeSponsor };
}
