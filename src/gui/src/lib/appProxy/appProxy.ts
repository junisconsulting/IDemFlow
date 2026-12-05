/**
 * Pure rules for the App Proxy page.
 *
 * Graph exposes the Application Proxy facts (external/internal URL,
 * pre-authentication type, SSO mode, custom-domain certificate) as raw enum
 * strings and nested objects on the application's `onPremisesPublishing`
 * block. This module turns them into the labels and verdicts an identity
 * admin reads in the table and the CSV, so the two can never disagree.
 *
 * State-free and Graph-free on purpose, so every rule is testable without a
 * tenant (same split as `src/lib/scim/scimConnection.ts`: pure rules here,
 * the I/O one level up in the hook).
 */

import { credentialStatus } from "@/lib/apps/credentials";
import type { AppProxyApp, GraphOnPremisesPublishing } from "@/types/appProxyApp";

// ── Label maps (shared by table cells, enum filters and CSV) ────────────

/** onPremisesPublishing.externalAuthenticationType */
export const PREAUTH_LABEL: Record<string, string> = {
  aadPreAuthentication: "Microsoft Entra ID",
  passthru: "Passthrough",
};

/** onPremisesPublishing.singleSignOnSettings.singleSignOnMode */
export const SSO_MODE_LABEL: Record<string, string> = {
  none: "None",
  onPremisesKerberos: "Kerberos (KCD)",
  aadHeaderBased: "Header-based (Entra)",
  pingHeaderBased: "Header-based (PingAccess)",
  oAuthToken: "OAuth token",
};

/** onPremisesPublishing.applicationServerTimeout */
export const TIMEOUT_LABEL: Record<string, string> = {
  default: "Default (85 s)",
  long: "Long (180 s)",
};

/**
 * onPremisesPublishing.applicationType — system-set, only present on
 * Microsoft Entra Private Access apps, which share the App Proxy tag and
 * connector infrastructure. Classic web apps carry no value.
 */
const APP_TYPE_LABEL: Record<string, string> = {
  nonwebapp: "Private Access (non-web)",
  quickaccessapp: "Private Access (Quick Access)",
};

/**
 * Admin-facing label for a Graph enum value. An unknown value is shown raw
 * rather than hidden — a string the admin can search for beats "unknown".
 * `empty` is what a missing value renders as ("—" on screen, "" in CSV).
 */
export function enumLabel(
  labels: Record<string, string>,
  value: string | null | undefined,
  empty = "—"
): string {
  if (!value) return empty;
  return labels[value] ?? value;
}

/** "Web app" unless Graph marks the app as a Private Access type. */
export function appTypeLabel(applicationType: string | null | undefined): string {
  if (!applicationType) return "Web app";
  return APP_TYPE_LABEL[applicationType] ?? applicationType;
}

/** "Yes" / "No" for the boolean switches; `empty` for an unset one ("—" on screen, "" in CSV). */
export function yesNo(value: boolean | null | undefined, empty = "—"): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return empty;
}

// ── Verdicts ────────────────────────────────────────────────────────────

/**
 * Whether the app is published on a verified custom domain. Graph fills
 * `verifiedCustomDomainCertificatesMetadata` exactly when a custom domain
 * (and therefore its certificate) is configured and leaves it null on the
 * default domain — so the metadata, not the URL's host suffix, is the
 * authoritative signal, and it holds in every cloud.
 */
export function hasCustomDomain(publishing: GraphOnPremisesPublishing | null): boolean {
  return !!publishing?.verifiedCustomDomainCertificatesMetadata;
}

/** Combined sign-in + publishing state of one App Proxy app. */
export type PublishingStatus =
  | "active"
  | "publishing-off"
  | "app-disabled"
  | "not-configured"
  | "unknown";

export const STATUS_LABEL: Record<PublishingStatus, string> = {
  active: "Active",
  "publishing-off": "Publishing off",
  "app-disabled": "App disabled",
  "not-configured": "Not configured",
  unknown: "Unknown",
};

/**
 * First matching rule wins: a disabled service principal blocks every sign-in
 * regardless of the publishing switch, so it is the fact worth seeing first.
 * A missing publishing block splits on whether the application object itself
 * was readable: readable-but-empty is a governance finding (stale App Proxy
 * tag, or App Proxy not enabled in the tenant), unreadable is a read gap —
 * and neither may masquerade as "Active".
 */
export function publishingStatus(
  app: Pick<AppProxyApp, "accountEnabled" | "publishing" | "appObjectId">
): PublishingStatus {
  if (!app.accountEnabled) return "app-disabled";
  if (!app.publishing) return app.appObjectId ? "not-configured" : "unknown";
  if (app.publishing.isOnPremPublishingEnabled === false) return "publishing-off";
  return "active";
}

/** Custom-domain certificate health; "default" = no certificate to manage. */
export type CertStatus = "default" | "active" | "expiring" | "expired" | "unknown";

export const CERT_LABEL: Record<CertStatus, string> = {
  default: "Default domain",
  active: "Valid",
  expiring: "Expiring",
  expired: "Expired",
  unknown: "Expiry unknown",
};

/**
 * Classify the custom-domain certificate by its expiry date, reusing the
 * 30-day window the App Registrations page applies to credentials so both
 * views call the same certificate "expiring". Metadata without an expiry
 * date is reported as unknown, never as valid.
 */
export function certStatus(publishing: GraphOnPremisesPublishing | null): CertStatus {
  const cert = publishing?.verifiedCustomDomainCertificatesMetadata;
  if (!cert) return "default";
  if (!cert.expiryDate) return "unknown";
  return credentialStatus(cert.expiryDate);
}
