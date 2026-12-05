import { useCallback, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { getErrorMessage } from "@/lib/errors";
import { GUEST_INVITE_SCOPES } from "@/config/authConfig";

interface InviteGuestPayload {
  email: string;
  /** Optional personal message included in the invitation email */
  message?: string;
}

interface InviteGuestResult {
  invitedUserEmailAddress: string;
  inviteRedeemUrl: string;
  status: string;
  /** Object id of the guest account Graph created for the invitation, for a targeted list refresh */
  invitedUserId: string | null;
}

/**
 * Hook for inviting external guest users via POST /invitations.
 * Requires User.Invite.All scope.
 */
export function useInviteGuest() {
  const graphFetch = useGraphFetch();
  const [isInviting, setIsInviting] = useState(false);

  const inviteGuest = useCallback(
    async (payload: InviteGuestPayload): Promise<InviteGuestResult> => {
      setIsInviting(true);
      try {
        const response = await graphFetch("/invitations", {
          method: "POST",
          scopes: GUEST_INVITE_SCOPES,
          body: JSON.stringify({
            invitedUserEmailAddress: payload.email,
            inviteRedirectUrl: "https://myapps.microsoft.com",
            sendInvitationMessage: true,
            invitedUserMessageInfo: payload.message
              ? { customizedMessageBody: payload.message }
              : undefined,
          }),
        });
        const data = await response.json();
        return {
          invitedUserEmailAddress: data.invitedUserEmailAddress,
          inviteRedeemUrl: data.inviteRedeemUrl,
          status: data.status,
          invitedUserId: data.invitedUser?.id ?? null,
        };
      } catch (err) {
        throw new Error(getErrorMessage(err));
      } finally {
        setIsInviting(false);
      }
    },
    [graphFetch]
  );

  return { inviteGuest, isInviting };
}
