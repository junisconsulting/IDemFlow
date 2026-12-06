import { useQuery, useQueryClient } from "@tanstack/react-query";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { SIGN_IN_METHODS_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { graphBatch } from "@/lib/graph/graphBatch";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { SIGN_IN_METHOD_ROLES, type AccountMethods, type AuthMethod } from "@/lib/users/signInMethods";

/**
 * What the start page and the Admin accounts tab show for this read: loading;
 * refused, naming the missing role or permission; failed with a reason; or
 * each account's own outcome (spec admin-passkey-read, decisions 4, 10, 11).
 */
export type AdminSignInMethodsState =
  | { status: "loading" }
  | { status: "refused"; needs: string }
  | { status: "failed"; reason: string }
  | { status: "ok"; byId: ReadonlyMap<string, AccountMethods> };

/** What a read without consent names (decisions 11, 17). */
export const CONSENT_NEEDED = "the permission UserAuthenticationMethod.Read.All (admin consent)";

/** Why one account could not be read, by the status of its sub-request (decision 41). */
function unknownFor(status: number): AccountMethods {
  if (status === 403) return { state: "unknown", reason: `Needs ${SIGN_IN_METHOD_ROLES}.`, refused: true };
  if (status === 429) return { state: "unknown", reason: "Microsoft throttled the read. Try again." };
  if (status === 404) return { state: "unknown", reason: "The account no longer exists." };
  return { state: "unknown", reason: `Could not be read (HTTP ${status}). Try again.` };
}

/**
 * The sign-in methods of the given accounts: one `GET /users/{id}/authentication/methods`
 * each, 20 to a `$batch` (ADR 0028; Microsoft documents no licence for it). An
 * account that cannot be read is unknown with its reason, never "no methods";
 * a refusal on every account throws (graphBatch), which the hook names.
 */
export async function fetchAdminSignInMethods(
  graphFetch: GraphFetchFn,
  ids: readonly string[]
): Promise<Map<string, AccountMethods>> {
  const answers = await graphBatch(
    graphFetch,
    ids.map((id) => ({ id, url: `/users/${id}/authentication/methods` })),
    SIGN_IN_METHODS_READ_SCOPES
  );
  const byId = new Map<string, AccountMethods>();
  for (const id of ids) {
    const answer = answers.get(id);
    const body = answer?.body as { value?: AuthMethod[]; "@odata.nextLink"?: string } | undefined;
    if (answer?.status !== 200 || !body?.value) byId.set(id, unknownFor(answer?.status ?? 0));
    // A user holds a handful of methods; a further page would hide some of them.
    else if (body["@odata.nextLink"]) byId.set(id, { state: "unknown", reason: "Only part of the methods was returned. Try again." });
    else byId.set(id, { state: "read", methods: body.value });
  }
  return byId;
}

/** The missing role or permission a refused read names, or null for any other failure. */
export function refusalOf(error: unknown): string | null {
  if (error instanceof InteractionRequiredAuthError) return CONSENT_NEEDED;
  if (error instanceof GraphApiError && error.status === 403) return SIGN_IN_METHOD_ROLES;
  return null;
}

/** The answer for no admin accounts; one constant, so a consumer's memo holds. */
const NO_ACCOUNTS: ReadonlyMap<string, AccountMethods> = new Map();

/**
 * The sign-in methods of the enabled admin accounts, shared by the start page
 * and the Admin accounts tab (decision 2). `ids` undefined holds the read and
 * reports loading. The read never prompts (decisions 11, 17): a prompt the
 * Admin accounts tab started by itself would, after a refused consent, return
 * to the tab and prompt again. `retryWithSignIn` asks once, on a click.
 * Cached per tenant and account set for the session, the last values kept
 * while a changed set is read; Refresh invalidates the
 * `["adminSignInMethods", tenantKey]` prefix. A refusal shows in place
 * (`silentRefusal`), not as a toast.
 */
export function useAdminSignInMethods(
  ids: readonly string[] | undefined
): AdminSignInMethodsState & { dataUpdatedAt: number; retryWithSignIn: () => void } {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  const queryClient = useQueryClient();
  // Sorted, so the same accounts in another order share one cache entry.
  const accounts = ids ? [...new Set(ids)].sort() : undefined;
  const queryKey = ["adminSignInMethods", tenantKey, accounts];
  const read = (interactive: boolean) =>
    fetchAdminSignInMethods((url, options) => graphFetch(url, { ...options, interactive }), accounts!);

  const query = useQuery({
    queryKey,
    queryFn: () => read(false),
    enabled: accounts !== undefined && accounts.length > 0,
    staleTime: Infinity,
    // The last values while a changed account set is read, never another tenant's
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === tenantKey ? previous : undefined),
    meta: { silentRefusal: true },
  });
  // The one interactive read: the same entry, so its answer reaches both pages; a failure lands in the query's error
  const retryWithSignIn = () => void queryClient.fetchQuery({ queryKey, queryFn: () => read(true), staleTime: 0 }).catch(() => {});

  const { dataUpdatedAt } = query;
  if (accounts?.length === 0) return { status: "ok", byId: NO_ACCOUNTS, dataUpdatedAt, retryWithSignIn };
  if (query.data) return { status: "ok", byId: query.data, dataUpdatedAt, retryWithSignIn };
  if (query.error) {
    const needs = refusalOf(query.error);
    return needs
      ? { status: "refused", needs, dataUpdatedAt, retryWithSignIn }
      : { status: "failed", reason: getErrorMessage(query.error), dataUpdatedAt, retryWithSignIn };
  }
  return { status: "loading", dataUpdatedAt, retryWithSignIn };
}
