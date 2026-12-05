import { useMsal } from "@azure/msal-react";
import { useQuery } from "@tanstack/react-query";
import { CLOUDS } from "@/config/clouds";
import { ORG_READ_SCOPES } from "@/config/authConfig";
import { homeTenantFallback } from "@/contexts/TenantContext";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import { executeGraphFetch } from "@/lib/graph/executeGraphFetch";
import { recipientAddress } from "@/lib/mailRecipients";

/**
 * Where a test mail to the signed-in admin can arrive: the home account's mailbox, else its
 * first alternate email (otherMails), the address IDemFlow sends an admin account's
 * notifications to. Never the UPN: an IDemFlow admin account has no mailbox, so a mail to it
 * never arrives. `undefined` while reading or when the read failed, `null` when the account
 * has neither.
 */
export function useMyMailAddress(): string | null | undefined {
  const { instance } = useMsal();
  const account = useHomeAccount();
  const { data } = useQuery({
    queryKey: ["my-mail-address", account?.homeAccountId],
    enabled: !!account,
    staleTime: Infinity,
    queryFn: async () => {
      const session = { tenant: homeTenantFallback(), instance, account: account ?? null, graphBaseUrl: CLOUDS.global.graphBaseUrl, graphBetaUrl: CLOUDS.global.graphBetaUrl, isHome: true };
      const res = await executeGraphFetch(session, "/me?$select=mail,otherMails", { scopes: ORG_READ_SCOPES });
      return recipientAddress(await res.json());
    },
  });
  return data;
}

/** The toast for a test send that has no address to go to. */
export function noMailAddressToast(address: string | null | undefined): { title: string; description: string } {
  return address === null
    ? {
        title: "Your account has no mailbox and no alternate email address",
        description: "A test email could not arrive anywhere. Add an alternate email address (otherMails) to your account, or sign in with an account that has a mailbox.",
      }
    : { title: "Your email address is not known yet", description: "It is still being read, or the read failed. Wait a moment and try again; if this persists, reload the page." };
}
