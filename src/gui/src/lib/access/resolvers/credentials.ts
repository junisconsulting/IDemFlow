/**
 * Credential resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch and returns rows. The pure projection lives in
 * `lib/apps/credentials.ts`, shared with the App Registrations page so the two
 * views cannot classify expiry differently.
 *
 * Credentials live on TWO objects and both are read, because SP-level
 * credentials are a common blind spot: an admin who checks only the application
 * object misses a secret added directly to the service principal, and that
 * secret authenticates as the principal just the same.
 *
 * The application read is best-effort by design, not by accident: a
 * multi-tenant application's service principal exists in this tenant while its
 * application object lives in the publisher's, so `/applications(appId=…)`
 * legitimately 404s. That is a known-unknown the footnote states, not an error.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { APP_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { buildCredentials, holdsNoCredential } from "@/lib/apps/credentials";
import type {
  GraphKeyCredential,
  GraphPasswordCredential,
  GraphFederatedIdentityCredential,
} from "@/lib/apps/credentials";
import type { AppCredential } from "@/types/appRegistration";
import type { AccessPrincipal } from "@/types/access";

/** The credential-bearing shape both /servicePrincipals and /applications return. */
interface RawCredentialHolder {
  keyCredentials?: GraphKeyCredential[];
  passwordCredentials?: GraphPasswordCredential[];
  federatedIdentityCredentials?: GraphFederatedIdentityCredential[];
}

/** What the analyzer could and could not read, so the UI can say which. */
export interface CredentialResult {
  credentials: AppCredential[];
  /**
   * True when the application object behind this service principal could not
   * be read — normal for a multi-tenant app registered in another tenant, and
   * the reason a "no credentials" result must not be read as "cannot
   * authenticate".
   */
  applicationUnreadable: boolean;
}

/**
 * Resolve every credential that can authenticate as this principal.
 *
 * For a managed identity, only federated credentials are kept. Azure issues and
 * rotates a managed identity's certificate internally (90-day lifetime, renewed
 * at 45) and nobody can read, add or remove it — surfacing it with an expiry
 * column would invent a governance signal that does not exist.
 */
export async function resolveCredentials(
  graphFetch: GraphFetchFn,
  principal: AccessPrincipal,
): Promise<CredentialResult> {
  const spRes = await graphFetch(
    `/servicePrincipals/${principal.id}?$select=id,appId,keyCredentials,passwordCredentials&$expand=federatedIdentityCredentials`,
    { scopes: APP_READ_SCOPES },
  );
  const sp = (await spRes.json()) as RawCredentialHolder;

  let app: RawCredentialHolder | null = null;
  let applicationUnreadable = false;
  // Managed identities have no application object at all, so there is nothing
  // to look for and a 404 would be noise rather than information.
  if (principal.kind !== "managedIdentity" && principal.appId) {
    try {
      const appRes = await graphFetch(
        `/applications(appId='${principal.appId}')?$select=id,keyCredentials,passwordCredentials&$expand=federatedIdentityCredentials`,
        { scopes: APP_READ_SCOPES },
      );
      app = (await appRes.json()) as RawCredentialHolder;
    } catch {
      applicationUnreadable = true;
    }
  }

  const credentials = [
    ...buildCredentials(
      sp.keyCredentials ?? [],
      sp.passwordCredentials ?? [],
      sp.federatedIdentityCredentials ?? [],
    ),
    ...(app
      ? buildCredentials(
          app.keyCredentials ?? [],
          app.passwordCredentials ?? [],
          app.federatedIdentityCredentials ?? [],
        )
      : []),
  ];

  // Both objects can carry the same credential (Graph mirrors some onto the
  // service principal), so collapse on the key id — one credential, one row.
  const seen = new Set<string>();
  const deduped = credentials.filter((c) =>
    seen.has(c.keyId) ? false : (seen.add(c.keyId), true),
  );

  return {
    credentials:
      principal.kind === "managedIdentity"
        ? deduped.filter((c) => c.type === "FederatedIdentity")
        : deduped,
    applicationUnreadable,
  };
}

/** Map a credential read failure to an actionable note. */
export function mapCredentialError(err: unknown): string {
  if (err instanceof GraphApiError && err.status === 403)
    return (
      "No permission to read this principal's credentials — the app " +
      "registration needs Application.Read.All with admin consent."
    );
  return `Couldn't load credentials: ${getErrorMessage(err)}`;
}

/** Session cache key of one app's "does it hold a credential" check, read from the Last Usage tooltip. */
export const CREDENTIAL_CHECK_KEY = "credentialCheck";

/**
 * Whether one app holds a credential, for the Last Usage tooltip: "none"
 * lets it show the report's "App-only auth" value as "Delegated"
 * (holdsNoCredential), "has" keeps Microsoft's label, and "unknown" (the
 * application unreadable, any failure) keeps it too, because unknown is never
 * none. Never throws, since a tooltip is no place for an error toast, and
 * acquires its token silently only, so a hover never redirects.
 */
export async function readCredentialCheck(
  graphFetch: GraphFetchFn,
  servicePrincipalId: string,
  appId: string,
  servicePrincipalType: string,
): Promise<"none" | "has" | "unknown"> {
  try {
    const read = await resolveCredentials(
      (url, options) => graphFetch(url, { ...options, interactive: false }),
      { id: servicePrincipalId, appId, displayName: appId, kind: "servicePrincipal" },
    );
    if (read.applicationUnreadable) return "unknown";
    return holdsNoCredential(servicePrincipalType, appId, read) ? "none" : "has";
  } catch {
    return "unknown";
  }
}

/** Drop the tenant's cached credential checks, when a list is read afresh. */
export function forgetCredentialChecks(queryClient: QueryClient, tenantKey: string): void {
  queryClient.removeQueries({ queryKey: [CREDENTIAL_CHECK_KEY, tenantKey] });
}
