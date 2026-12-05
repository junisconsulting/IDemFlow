/**
 * TanStack Table column definitions for the App Proxy table.
 *
 * The page is an inventory — "which applications are published to the
 * internet through Application Proxy, and how are they protected?" — so the
 * columns that carry a security verdict (Pre-auth, Assignment, Certificate)
 * colour their risky values, and everything else is plain fact.
 *
 * The expanded detail panel mirrors the Entra portal's Application proxy
 * blade (Basic / Advanced), so an admin can compare the two side by side
 * without translating field names. Labels live in lib/appProxy/appProxy.ts
 * because the CSV export and the enum filters share them; only presentation
 * belongs here.
 */

import { createColumnHelper } from "@tanstack/react-table";
import type { Row } from "@tanstack/react-table";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  booleanFilterFn,
  enumFilterFn,
  optionsFrom,
  textContainsFilterFn,
} from "@/components/data-table";
import { DetailField } from "@/components/shared/DetailField";
import { formatDate } from "@/lib/dateUtils";
import { getEntraServicePrincipalUrl } from "@/lib/urls";
import {
  CERT_LABEL,
  PREAUTH_LABEL,
  SSO_MODE_LABEL,
  STATUS_LABEL,
  TIMEOUT_LABEL,
  appTypeLabel,
  certStatus,
  enumLabel,
  hasCustomDomain,
  publishingStatus,
  yesNo,
  type CertStatus,
  type PublishingStatus,
} from "@/lib/appProxy/appProxy";
import type { AppProxyApp } from "@/types/appProxyApp";

const columnHelper = createColumnHelper<AppProxyApp>();

/** Badge colour classes — the same palette the SCIM health badges use. */
const BADGE = {
  red: "bg-red-100 text-red-800 border-red-200",
  amber: "bg-amber-100 text-amber-800 border-amber-200",
  emerald: "bg-emerald-100 text-emerald-800 border-emerald-200",
  muted: "bg-muted text-muted-foreground border-border",
} as const;

const STATUS_BADGE: Record<PublishingStatus, string> = {
  active: BADGE.emerald,
  "publishing-off": BADGE.amber,
  "app-disabled": BADGE.muted,
  "not-configured": BADGE.amber,
  unknown: BADGE.muted,
};

/** Text colour for the certificate cell — a cert past or near expiry is an incident waiting. */
const CERT_COLOR: Record<CertStatus, string> = {
  default: "text-muted-foreground",
  unknown: "text-muted-foreground",
  active: "",
  expiring: "text-amber-600 font-medium",
  expired: "text-red-600 font-medium",
};

/** Monospace, truncated URL; `link` opens it in a new tab. */
function UrlCell({ url, link = false }: { url: string | null | undefined; link?: boolean }) {
  if (!url) return <span className="text-sm text-muted-foreground">—</span>;
  const text = (
    <span className="block text-xs font-mono truncate max-w-[260px]" title={url}>
      {url}
    </span>
  );
  if (!link) return text;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex max-w-full items-center gap-1 hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      {text}
      <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
    </a>
  );
}

/** Column set of the App Proxy table — inventory columns plus the three coloured verdicts. */
export function getAppProxyColumns() {
  return [
    // ── Expand toggle ─────────────────────────────────────────────────
    columnHelper.display({
      id: "expand",
      header: () => null,
      enableHiding: false,
      cell: ({ row }) => (
        <button
          type="button"
          className="p-0"
          onClick={(e) => {
            e.stopPropagation();
            row.toggleExpanded();
          }}
          aria-label={row.getIsExpanded() ? "Collapse row" : "Expand row"}
        >
          {row.getIsExpanded() ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      ),
      enableSorting: false,
      enableColumnFilter: false,
      size: 30,
    }),

    // ── Application (+ appId subtitle, UX rule 1) ─────────────────────
    columnHelper.accessor("displayName", {
      header: "Application",
      enableHiding: false,
      cell: ({ row }) => (
        <div>
          <a
            href={getEntraServicePrincipalUrl(row.original.spId, row.original.appId)}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium hover:underline inline-flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            {row.original.displayName}
            <ExternalLink className="h-3 w-3 text-muted-foreground" />
          </a>
          <span className="block text-xs font-mono text-muted-foreground truncate max-w-[220px]">
            {row.original.appId}
          </span>
        </div>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Application",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── What is exposed ───────────────────────────────────────────────
    columnHelper.accessor((row) => row.publishing?.externalUrl ?? "", {
      id: "externalUrl",
      header: "External URL",
      cell: ({ row }) => (
        <div className="space-y-1">
          <UrlCell url={row.original.publishing?.externalUrl} link />
          {hasCustomDomain(row.original.publishing) && (
            <Badge variant="outline" className={BADGE.muted}>
              Custom domain
            </Badge>
          )}
        </div>
      ),
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "External URL",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── Where it goes ─────────────────────────────────────────────────
    columnHelper.accessor((row) => row.publishing?.internalUrl ?? "", {
      id: "internalUrl",
      header: "Internal URL",
      cell: ({ row }) => <UrlCell url={row.original.publishing?.internalUrl} />,
      filterFn: textContainsFilterFn,
      meta: {
        displayName: "Internal URL",
        filterMeta: { filterVariant: "text" as const },
      },
    }),

    // ── Pre-authentication — the verdict this page exists for ─────────
    columnHelper.accessor(
      (row) => enumLabel(PREAUTH_LABEL, row.publishing?.externalAuthenticationType),
      {
        id: "preAuth",
        header: "Pre-auth",
        cell: ({ row, getValue }) => {
          const raw = row.original.publishing?.externalAuthenticationType;
          if (!raw) return <span className="text-sm text-muted-foreground">—</span>;
          const passthru = raw === "passthru";
          return (
            <Badge
              variant="outline"
              className={
                passthru ? BADGE.red : raw === "aadPreAuthentication" ? BADGE.emerald : BADGE.muted
              }
              title={
                passthru
                  ? "No pre-authentication: Conditional Access and MFA are not enforced at the proxy — the backend answers anyone who knows the URL."
                  : "Users authenticate against Microsoft Entra ID before any request reaches the backend."
              }
            >
              {getValue()}
            </Badge>
          );
        },
        filterFn: enumFilterFn,
        meta: {
          displayName: "Pre-auth",
          filterMeta: { filterVariant: "enum" as const, options: optionsFrom(PREAUTH_LABEL) },
        },
      }
    ),

    // ── Single sign-on mode ───────────────────────────────────────────
    columnHelper.accessor(
      (row) => enumLabel(SSO_MODE_LABEL, row.publishing?.singleSignOnSettings?.singleSignOnMode),
      {
        id: "sso",
        header: "SSO",
        cell: ({ getValue }) => <span className="text-sm">{getValue()}</span>,
        filterFn: enumFilterFn,
        meta: {
          displayName: "SSO",
          filterMeta: { filterVariant: "enum" as const, options: optionsFrom(SSO_MODE_LABEL) },
        },
      }
    ),

    // ── User assignment required ──────────────────────────────────────
    columnHelper.accessor("assignmentRequired", {
      header: "Assignment",
      cell: ({ getValue }) => {
        const required = getValue();
        return (
          <Badge
            variant="outline"
            className={required ? BADGE.muted : BADGE.amber}
            title={
              required
                ? "Only assigned users and groups can open the app."
                : "Every user in the tenant can open the app once pre-authenticated — assignment is not enforced."
            }
          >
            {required ? "Required" : "Not required"}
          </Badge>
        );
      },
      filterFn: booleanFilterFn,
      meta: {
        displayName: "Assignment",
        filterMeta: {
          filterVariant: "boolean" as const,
          trueLabel: "Required",
          falseLabel: "Not required",
        },
      },
    }),

    // ── Sign-in + publishing state ────────────────────────────────────
    columnHelper.accessor((row) => STATUS_LABEL[publishingStatus(row)], {
      id: "status",
      header: "Status",
      cell: ({ row, getValue }) => (
        <Badge variant="outline" className={STATUS_BADGE[publishingStatus(row.original)]}>
          {getValue()}
        </Badge>
      ),
      filterFn: enumFilterFn,
      meta: {
        displayName: "Status",
        filterMeta: { filterVariant: "enum" as const, options: optionsFrom(STATUS_LABEL) },
      },
    }),

    // ── Custom-domain certificate ─────────────────────────────────────
    columnHelper.accessor((row) => CERT_LABEL[certStatus(row.publishing)], {
      id: "certificate",
      header: "Certificate",
      cell: ({ row, getValue }) => {
        const status = certStatus(row.original.publishing);
        if (status === "default" || status === "unknown") {
          return <span className="text-sm text-muted-foreground">{getValue()}</span>;
        }
        const cert = row.original.publishing?.verifiedCustomDomainCertificatesMetadata;
        return (
          <span className={`text-sm ${CERT_COLOR[status]}`} title={cert?.subjectName ?? undefined}>
            {status === "expired" ? "Expired " : "Until "}
            {formatDate(cert?.expiryDate)}
          </span>
        );
      },
      filterFn: enumFilterFn,
      meta: {
        displayName: "Certificate",
        filterMeta: { filterVariant: "enum" as const, options: optionsFrom(CERT_LABEL) },
      },
    }),
  ];
}

/** Muted group heading inside the detail panel, mirroring the portal's tabs. */
function DetailGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
        {title}
      </p>
      <div className="grid grid-cols-3 gap-6">{children}</div>
    </div>
  );
}

/**
 * Expanded-row panel, structured like the Entra portal's Application proxy
 * blade: a Basic group (URLs, pre-authentication, SSL certificate) and an
 * Advanced group (timeout, cookies, URL translation) — so the admin can
 * compare row and portal field by field.
 */
export function renderExpandedAppProxyRow(row: Row<AppProxyApp>) {
  const a = row.original;
  const p = a.publishing;
  const sso = p?.singleSignOnSettings;
  const kerberos = sso?.kerberosSignOnSettings;
  const cert = p?.verifiedCustomDomainCertificatesMetadata;

  return (
    <div className="space-y-4 bg-muted/30 py-4 px-6">
      {!p && (
        <p className="text-sm text-muted-foreground">
          {a.appObjectId
            ? "Graph returns no Application Proxy configuration for this application. Typical causes: a stale App Proxy tag, or Application Proxy not being enabled in this tenant."
            : "The application object behind this enterprise application could not be read, so its Application Proxy configuration is not shown."}
        </p>
      )}

      {p && (
        <>
          <DetailGroup title="Basic">
            <DetailField label="Internal URL">
              <span className="font-mono text-xs break-all">{p.internalUrl || "—"}</span>
            </DetailField>
            <DetailField label="External URL">
              <span className="font-mono text-xs break-all">{p.externalUrl || "—"}</span>
            </DetailField>
            <DetailField label="Pre Authentication">
              {enumLabel(PREAUTH_LABEL, p.externalAuthenticationType)}
            </DetailField>
            <DetailField label="Single sign-on">
              {enumLabel(SSO_MODE_LABEL, sso?.singleSignOnMode)}
              {kerberos?.kerberosServicePrincipalName && (
                <span className="block font-mono text-xs">
                  {kerberos.kerberosServicePrincipalName}
                  {kerberos.kerberosSignOnMappingAttributeType && (
                    <span className="text-muted-foreground">
                      {" "}· {kerberos.kerberosSignOnMappingAttributeType}
                    </span>
                  )}
                </span>
              )}
            </DetailField>
            <DetailField label="SSL certificate">
              {cert ? (
                <>
                  <span className="block">{cert.subjectName || "—"}</span>
                  <span className="block text-muted-foreground">
                    Issued by {cert.issuerName || "—"} · valid until{" "}
                    {cert.expiryDate ? formatDate(cert.expiryDate) : "unknown"}
                  </span>
                  {cert.thumbprint && (
                    <span className="block font-mono text-xs break-all text-muted-foreground">
                      {cert.thumbprint}
                    </span>
                  )}
                </>
              ) : (
                "No SSL certificate required (default domain)"
              )}
            </DetailField>
            <DetailField label="Application type">{appTypeLabel(p.applicationType)}</DetailField>
          </DetailGroup>

          <DetailGroup title="Advanced">
            <DetailField label="Backend application timeout">
              {enumLabel(TIMEOUT_LABEL, p.applicationServerTimeout)}
            </DetailField>
            <DetailField label="Cookies">
              HttpOnly {yesNo(p.isHttpOnlyCookieEnabled)} · Secure {yesNo(p.isSecureCookieEnabled)}{" "}
              · Persistent {yesNo(p.isPersistentCookieEnabled)}
            </DetailField>
            <DetailField label="Translate URLs">
              Headers {yesNo(p.isTranslateHostHeaderEnabled)} · Body{" "}
              {yesNo(p.isTranslateLinksInBodyEnabled)}
            </DetailField>
            <DetailField label="Validate backend SSL certificate">
              {yesNo(p.isBackendCertificateValidationEnabled)}
            </DetailField>
            <DetailField label="Continuous Access Evaluation">
              {yesNo(p.isContinuousAccessEvaluationEnabled)}
            </DetailField>
            <DetailField label="Global Secure Access client">
              {yesNo(p.isAccessibleViaZTNAClient)}
            </DetailField>
          </DetailGroup>
        </>
      )}

      <div className="grid grid-cols-3 gap-6">
        <DetailField label="Object IDs">
          <span className="block font-mono text-xs break-all text-muted-foreground">
            Service principal {a.spId}
          </span>
          <span className="block font-mono text-xs break-all text-muted-foreground">
            Application {a.appObjectId ?? "—"}
          </span>
        </DetailField>
      </div>
    </div>
  );
}

/** Free-text search across the fields an admin would type into the box. */
export function appProxyGlobalFilterFn(
  row: { original: AppProxyApp },
  _columnId: string,
  filterValue: string
): boolean {
  if (!filterValue) return true;
  const lower = filterValue.toLowerCase();
  const a = row.original;

  const searchFields = [
    a.displayName,
    a.appId,
    a.publishing?.externalUrl ?? "",
    a.publishing?.internalUrl ?? "",
  ];

  return searchFields.some((f) => f.toLowerCase().includes(lower));
}
