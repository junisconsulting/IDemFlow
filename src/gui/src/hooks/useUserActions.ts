import { useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { ADMIN_ACCOUNT_WRITE_SCOPES } from "@/config/authConfig";
import { userWriteError } from "@/lib/users/userWriteDenied";

/**
 * Hook for common user management actions (enable, disable, delete).
 * All operations require User.ReadWrite.All.
 *
 * Errors propagate as the `GraphApiError` that `graphFetch` threw, status
 * and body intact, so callers can branch on 403 vs 404 vs 409 — except a
 * refused enable, disable or delete (403 Authorization_RequestDenied), which
 * becomes an `Error` naming the missing directory right. Callers are
 * responsible for running it through `getErrorMessage()` before showing it
 * — a raw Graph message must never reach the admin.
 */
export function useUserActions() {
  const graphFetch = useGraphFetch();

  /** Enable or disable a user account by flipping its `accountEnabled` flag. */
  const setUserEnabled = useCallback(
    async (userId: string, enabled: boolean): Promise<void> => {
      await graphFetch(`/users/${userId}`, {
        method: "PATCH",
        scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
        body: JSON.stringify({ accountEnabled: enabled }),
      }).catch((err: unknown) => {
        throw userWriteError(err, enabled ? "enable" : "disable");
      });
    },
    [graphFetch]
  );

  /** Delete a user account: it moves to the deleted users, restorable for 30 days */
  const deleteUser = useCallback(
    async (userId: string): Promise<void> => {
      await graphFetch(`/users/${userId}`, {
        method: "DELETE",
        scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
      }).catch((err: unknown) => {
        throw userWriteError(err, "delete");
      });
    },
    [graphFetch]
  );

  /** Resend a guest invitation by re-inviting the same email */
  const resendInvitation = useCallback(
    async (email: string): Promise<void> => {
      await graphFetch("/invitations", {
        method: "POST",
        scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
        body: JSON.stringify({
          invitedUserEmailAddress: email,
          inviteRedirectUrl: "https://myapps.microsoft.com",
          sendInvitationMessage: true,
        }),
      });
    },
    [graphFetch]
  );

  /**
   * Restore a soft-deleted user from the directory recycle bin.
   *
   * The endpoint is POST /directory/deletedItems/{id}/restore — note that
   * `id` is the SAME object ID the user had before deletion, not a separate
   * recycle-bin handle. Graph reinstates the account in-place along with
   * its UPN, group memberships, license assignments, and role assignments,
   * provided none of those resources have been re-purposed in the meantime.
   *
   * Common failure modes (each surfaces as a GraphApiError the caller maps
   * through getErrorMessage for its toast):
   *  - Window expired (>30 days since deletion): the object is hard-purged
   *    and Graph returns 404.
   *  - UPN conflict: a new account has been created with the same UPN
   *    while this one was in the recycle bin — Graph returns 400.
   *  - Permission missing: Directory.ReadWrite.All / User.ReadWrite.All
   *    is required; activate the matching PIM role first.
   */
  const restoreUser = useCallback(
    async (userId: string): Promise<void> => {
      await graphFetch(`/directory/deletedItems/${userId}/restore`, {
        method: "POST",
        scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
      });
    },
    [graphFetch]
  );

  return {
    setUserEnabled,
    deleteUser,
    resendInvitation,
    restoreUser,
  };
}
