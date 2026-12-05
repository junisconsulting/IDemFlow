import { useMemo } from "react";
import { useMsal } from "@azure/msal-react";
import type { AccountInfo } from "@azure/msal-browser";
import { homeAccount } from "@/lib/adminApi";

/**
 * The signed-in home-tenant account of this page's MSAL client — the one
 * `homeAccount()` picks, which is the account adminFetch sends a token for.
 *
 * Read from the instance, never `accounts[0]` or msal-react's `accounts`
 * state: the admin client, the self-service client and every connected
 * tenant's client share one account list per origin, in sign-in order, and
 * msal-react keeps its state when only an ID token was added (it compares
 * account identifiers only), so the state can lack this client's claims.
 * Recomputed whenever an MSAL interaction starts or ends (`inProgress`);
 * memoised so the account keeps its identity between renders for the hooks
 * that list it as a dependency.
 */
export function useHomeAccount(): AccountInfo | undefined {
  const { instance, inProgress } = useMsal();
  // inProgress is the recompute trigger, not an input.
  return useMemo(() => homeAccount(instance.getAllAccounts()), [instance, inProgress]);
}
