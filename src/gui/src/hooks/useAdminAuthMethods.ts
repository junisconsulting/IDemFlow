import { useQuery } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { AUTH_METHODS_REPORT_SCOPES } from "@/config/authConfig";
import { getErrorMessage, isPremiumLicenseError, isRoleRestrictionError } from "@/lib/errors";
import { readFullCollections } from "@/lib/graph/graphBatch";
import type { GraphFetchFn } from "@/lib/graphHelpers";

/** One row of the authentication-method registration report, as the admin-accounts tile reads it. */
export interface AuthMethodRegistration {
  userPrincipalName: string;
  /** Microsoft's method values, e.g. `passKeyDeviceBound`, `microsoftAuthenticatorPush`, `mobilePhone`. */
  methodsRegistered: string[];
}

/** Who may read the report (Microsoft's List userRegistrationDetails page, delegated access). */
const READER_ROLES = "Reports Reader, Security Reader, Security Administrator or Global Reader";

/**
 * What the admin-accounts tile shows for this read (spec ui-refocus, decision 23):
 * loading; refused, naming the missing role or licence; failed with a reason;
 * or the rows. A refusal is never "no passkey".
 */
export type AdminAuthMethodsState =
  | { status: "loading" }
  | { status: "refused"; needs: string }
  | { status: "failed"; reason: string }
  | { status: "ok"; rows: AuthMethodRegistration[] };

/** The report's read for one account: Microsoft documents `eq` on userPrincipalName, case-insensitive. */
export function registrationUrl(upn: string): string {
  // OData doubles a quote inside a string literal; the value is URL-encoded as a whole.
  const literal = encodeURIComponent(upn.replace(/'/g, "''"));
  return `/reports/authenticationMethods/userRegistrationDetails?$filter=userPrincipalName eq '${literal}'`;
}

/**
 * The registered methods of the given admin accounts: one `eq` read per account,
 * 20 to a `$batch`. A tenant-wide read would page through every user to find a
 * handful of admin accounts, and the suffix sits before the "@", where
 * `startswith` cannot reach it. Microsoft documents that the report leaves out
 * disabled users, so callers pass enabled accounts; an account the report has
 * no row for yet is simply absent from the result, never "no passkey".
 * Any account that cannot be read fails the read (`readFullCollections`), and a
 * refusal on every account throws the GraphApiError `refusalOf` names.
 */
export async function fetchAdminAuthMethods(
  graphFetch: GraphFetchFn,
  upns: readonly string[]
): Promise<AuthMethodRegistration[]> {
  const rows = await readFullCollections<AuthMethodRegistration>(
    graphFetch,
    new Map(upns.map((upn, i) => [String(i), registrationUrl(upn)])),
    AUTH_METHODS_REPORT_SCOPES,
    "authentication methods of the admin accounts"
  );
  return [...rows.values()].flat().map((r) => ({
    userPrincipalName: r.userPrincipalName,
    methodsRegistered: r.methodsRegistered ?? [],
  }));
}

/** The missing role or licence a refused read names, or null for any other failure. */
export function refusalOf(error: unknown): string | null {
  if (isPremiumLicenseError(error)) return "Microsoft Entra ID P1 or P2";
  if (isRoleRestrictionError(error)) return READER_ROLES;
  return null;
}

/**
 * The authentication methods the given admin accounts have registered, from
 * `GET /reports/authenticationMethods/userRegistrationDetails` (delegated
 * AuditLog.Read.All, Entra ID P1 or P2, and a reports reader role).
 *
 * `upns` = the enabled admin accounts' UPNs; `undefined` while they are not
 * known, which holds the read and reports loading. Cached per tenant and
 * account set for the session; the start page's Refresh invalidates the
 * `["adminAuthMethods", tenantKey]` prefix. An advisory read: a refusal shows
 * in the tile (`silentRefusal`), not as a toast.
 */
export function useAdminAuthMethods(upns: readonly string[] | undefined): AdminAuthMethodsState & {
  dataUpdatedAt: number;
} {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  // Sorted and lower-cased, so the same accounts in another order share one cache entry.
  const accounts = upns ? [...new Set(upns.map((u) => u.toLowerCase()))].sort() : undefined;

  const query = useQuery({
    queryKey: ["adminAuthMethods", tenantKey, accounts],
    queryFn: () => fetchAdminAuthMethods(graphFetch, accounts!),
    enabled: accounts !== undefined && accounts.length > 0,
    staleTime: Infinity,
    meta: { silentRefusal: true },
  });

  const { dataUpdatedAt } = query;
  if (accounts?.length === 0) return { status: "ok", rows: [], dataUpdatedAt };
  if (query.data) return { status: "ok", rows: query.data, dataUpdatedAt };
  if (query.error) {
    const needs = refusalOf(query.error);
    return needs
      ? { status: "refused", needs, dataUpdatedAt }
      : { status: "failed", reason: getErrorMessage(query.error), dataUpdatedAt };
  }
  return { status: "loading", dataUpdatedAt };
}
