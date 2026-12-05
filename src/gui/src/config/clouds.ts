/**
 * Cloud / endpoint abstraction — the single source of truth for which
 * Microsoft identity and Graph endpoints belong to which sovereign cloud.
 *
 * Multi-tenant IDemFlow connects tenants from different national clouds
 * (Azure Global and Azure China / 21Vianet). Each cloud is a physically
 * and logically separate instance with its own login and Microsoft Graph
 * endpoints — a token minted in one cloud is worthless in the other.
 * Every authority URL and every Graph base URL in the app MUST be derived
 * from this map so that cloud endpoints can never be accidentally mixed.
 *
 * The Express backend has no consumers of this map any more (the per-
 * tenant credential layer that needed it was removed alongside the self-
 * built drift snapshot engine), so the previous `src/gui/clouds.cjs`
 * CommonJS twin was deleted. If the backend grows a cloud-aware code
 * path again, mirror this map back into a `.cjs` rather than importing
 * the TS source.
 */

/** The sovereign clouds IDemFlow can connect tenants from. */
export type CloudId = "global" | "china";

/** Resolved endpoint set for one sovereign cloud. */
export interface CloudEndpoints {
  /** Human-readable cloud name for UI labels. */
  displayName: string;
  /** MSAL authority host — no trailing slash, no tenant segment. */
  authorityHost: string;
  /** Microsoft Graph base URL including the /v1.0 path segment. */
  graphBaseUrl: string;
  /** Microsoft Graph beta base URL. China beta parity is only partial. */
  graphBetaUrl: string;
  /** Authority host without scheme — used for MSAL `knownAuthorities`. */
  authorityDomain: string;
}

/**
 * The endpoint map. Azure Global is the public/commercial cloud; Azure
 * China is operated by 21Vianet and is a fully isolated sovereign cloud
 * (separate app registrations, separate consent, partial Graph parity).
 */
export const CLOUDS: Record<CloudId, CloudEndpoints> = {
  global: {
    displayName: "Azure Global",
    authorityHost: "https://login.microsoftonline.com",
    graphBaseUrl: "https://graph.microsoft.com/v1.0",
    graphBetaUrl: "https://graph.microsoft.com/beta",
    authorityDomain: "login.microsoftonline.com",
  },
  china: {
    displayName: "Azure China (21Vianet)",
    authorityHost: "https://login.partner.microsoftonline.cn",
    graphBaseUrl: "https://microsoftgraph.chinacloudapi.cn/v1.0",
    graphBetaUrl: "https://microsoftgraph.chinacloudapi.cn/beta",
    authorityDomain: "login.partner.microsoftonline.cn",
  },
};

/**
 * Build the MSAL authority URL for a specific tenant in a specific cloud,
 * e.g. `https://login.microsoftonline.com/{tenantId}`.
 */
export function authorityFor(cloud: CloudId, tenantId: string): string {
  return `${CLOUDS[cloud].authorityHost}/${tenantId}`;
}
