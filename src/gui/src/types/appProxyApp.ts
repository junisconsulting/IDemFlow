/**
 * Graph `onPremisesPublishing` — the Application Proxy block on an
 * application object. Beta only; there is no v1.0 equivalent.
 *
 * Only the fields the page renders are modelled (mirroring the Entra
 * portal's Application proxy blade, Basic + Advanced). Everything is
 * optional because Graph omits what was never set, and nullable because
 * the portal writes explicit nulls for some of them.
 */
export interface GraphOnPremisesPublishing {
  /** Published URL, e.g. https://intranet-contoso.msappproxy.net/ */
  externalUrl?: string | null;
  /** Backend URL the connector forwards to, e.g. https://intranet/ */
  internalUrl?: string | null;
  /** `aadPreAuthentication` | `passthru` */
  externalAuthenticationType?: string | null;
  /** System-set: `quickaccessapp` | `nonwebapp` for Private Access apps; absent for classic web apps */
  applicationType?: string | null;
  /** `default` (85 s) | `long` (180 s) */
  applicationServerTimeout?: string | null;
  /** System-set: whether the app is currently published */
  isOnPremPublishingEnabled?: boolean | null;
  isBackendCertificateValidationEnabled?: boolean | null;
  isHttpOnlyCookieEnabled?: boolean | null;
  isSecureCookieEnabled?: boolean | null;
  isPersistentCookieEnabled?: boolean | null;
  isTranslateHostHeaderEnabled?: boolean | null;
  isTranslateLinksInBodyEnabled?: boolean | null;
  isContinuousAccessEvaluationEnabled?: boolean | null;
  isAccessibleViaZTNAClient?: boolean | null;
  singleSignOnSettings?: {
    /** `none` | `onPremisesKerberos` | `aadHeaderBased` | `pingHeaderBased` | `oAuthToken` */
    singleSignOnMode?: string | null;
    kerberosSignOnSettings?: {
      kerberosServicePrincipalName?: string | null;
      kerberosSignOnMappingAttributeType?: string | null;
    } | null;
  } | null;
  /** null when the app uses the default *.msappproxy.net domain */
  verifiedCustomDomainCertificatesMetadata?: {
    subjectName?: string | null;
    issuerName?: string | null;
    expiryDate?: string | null;
    thumbprint?: string | null;
  } | null;
}

/**
 * One row of the App Proxy page: the enterprise application (service
 * principal) joined with the publishing block of its application object.
 */
export interface AppProxyApp {
  spId: string;
  appId: string;
  /** Application object id; null when the application object could not be read */
  appObjectId: string | null;
  displayName: string;
  accountEnabled: boolean;
  /** servicePrincipal.appRoleAssignmentRequired — "User assignment required?" in the portal */
  assignmentRequired: boolean;
  /**
   * null in two distinct situations the detail panel tells apart via
   * `appObjectId`: the application object was unreadable (appObjectId null),
   * or Graph reports no App Proxy configuration for it (appObjectId set —
   * stale tag, or Application Proxy not enabled in the tenant).
   */
  publishing: GraphOnPremisesPublishing | null;
}
