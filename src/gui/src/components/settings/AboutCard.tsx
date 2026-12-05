import { useMemo } from "react";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import {
  Info,
  Building2,
  Mail,
  FileText,
  Server,
  ExternalLink,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import {
  VENDOR,
  PRODUCT,
  copyrightLine,
  formatAddress,
} from "@/config/vendor";
import { ALL_PERMISSION_SCOPES } from "@/config/authConfig";

/**
 * About / vendor information card shown under Settings > About.
 *
 * Consolidates everything a commercial customer or support engineer needs
 * to identify the product, contact the vendor, or audit the legal basis of
 * the deployment — without exposing sensitive tenant data.
 */
export function AboutCard() {
  const account = useHomeAccount();

  // Readable build date (en-GB locale gives an unambiguous DD/MM/YYYY)
  const buildDateFormatted = useMemo(() => {
    try {
      return new Date(PRODUCT.buildDate).toLocaleString("en-GB", {
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return PRODUCT.buildDate;
    }
  }, []);

  // Tenant identifier & domain — pulled from the MSAL account so the
  // admin can verify which tenant the tool is connected to.
  const tenantId =
    (account?.tenantId as string | undefined) ??
    (account?.idTokenClaims as { tid?: string } | undefined)?.tid ??
    "—";
  const tenantDomain =
    (account?.idTokenClaims as { preferred_username?: string } | undefined)
      ?.preferred_username?.split("@")[1] ?? "—";

  return (
    <div className="space-y-6">
      {/* ═══════════════ Product identity ═══════════════ */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Info className="h-5 w-5 text-primary" />
            <CardTitle>Product</CardTitle>
          </div>
          <CardDescription>{PRODUCT.tagline}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <InfoRow label="Name" value={PRODUCT.name} />
          <InfoRow
            label="Version"
            value={
              <span className="inline-flex items-center gap-2">
                {/* Links to this version's release notes on GitHub */}
                <ExternalLinkText
                  href={`${PRODUCT.repository}/releases/tag/v${PRODUCT.version}`}
                >
                  <Badge variant="secondary" className="font-mono text-xs">
                    v{PRODUCT.version}
                  </Badge>
                </ExternalLinkText>
                {PRODUCT.commitHash !== "dev" && (
                  <Badge variant="outline" className="font-mono text-xs">
                    {PRODUCT.commitHash}
                  </Badge>
                )}
              </span>
            }
          />
          <InfoRow label="Build" value={buildDateFormatted} />
          <InfoRow
            label="License"
            value={
              <span className="inline-flex items-center gap-2">
                <Badge variant="secondary" className="font-mono text-xs">
                  {PRODUCT.licenseSpdx}
                </Badge>
                <ExternalLinkText href={`${PRODUCT.repository}/blob/main/LICENSE`}>
                  License text
                </ExternalLinkText>
              </span>
            }
          />
          <InfoRow
            label="Source Code"
            value={
              <ExternalLinkText href={PRODUCT.repository}>
                {PRODUCT.repository.replace(/^https?:\/\//, "")}
              </ExternalLinkText>
            }
          />
          {/* Licensing hint: names the license and points to its full text
              instead of paraphrasing obligations; commercial terms come from
              the vendor. */}
          <p className="text-xs text-muted-foreground">
            IDemFlow is open source under {PRODUCT.licenseSpdx} — see the
            LICENSE file for your rights and obligations. For use under
            commercial terms, contact{" "}
            <a
              href={`mailto:${VENDOR.contacts.support}?subject=${encodeURIComponent(
                `${PRODUCT.name} — Commercial license enquiry`,
              )}`}
              className="text-primary hover:underline"
            >
              {VENDOR.contacts.support}
            </a>
            .
          </p>
        </CardContent>
      </Card>

      {/* ═══════════════ Vendor (publisher) ═══════════════ */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-primary" />
            <CardTitle>Vendor</CardTitle>
          </div>
          <CardDescription>
            Publisher of the software, not the operator of this instance
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <InfoRow label="Company" value={VENDOR.legalName} />
          <InfoRow label="Address" value={formatAddress()} />
          <InfoRow
            label="Managing Directors"
            value={VENDOR.managingDirectors.join(", ")}
          />
          <InfoRow
            label="Commercial Register"
            value={`${VENDOR.registrationCourt}, ${VENDOR.registrationNumber}`}
          />
          <InfoRow label="VAT ID" value={VENDOR.vatId} />
          <InfoRow
            label="Website"
            value={
              <ExternalLinkText href={VENDOR.website}>
                {VENDOR.website.replace(/^https?:\/\//, "")}
              </ExternalLinkText>
            }
          />
        </CardContent>
      </Card>

      {/* ═══════════════ Contacts ═══════════════ */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-primary" />
            <CardTitle>Contact</CardTitle>
          </div>
          <CardDescription>
            Reach out for support, sales, or security questions
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <InfoRow
            label="Support"
            value={
              <a
                href={`mailto:${VENDOR.contacts.support}`}
                className="text-primary hover:underline"
              >
                {VENDOR.contacts.support}
              </a>
            }
          />
          {VENDOR.contacts.sales && (
            <InfoRow
              label="Sales"
              value={
                <a
                  href={`mailto:${VENDOR.contacts.sales}`}
                  className="text-primary hover:underline"
                >
                  {VENDOR.contacts.sales}
                </a>
              }
            />
          )}
          {VENDOR.contacts.security && (
            <InfoRow
              label="Security"
              value={
                <a
                  href={`mailto:${VENDOR.contacts.security}`}
                  className="text-primary hover:underline"
                >
                  {VENDOR.contacts.security}
                </a>
              }
            />
          )}
          {VENDOR.contacts.privacy && (
            <InfoRow
              label="Data Protection"
              value={
                <a
                  href={`mailto:${VENDOR.contacts.privacy}`}
                  className="text-primary hover:underline"
                >
                  {VENDOR.contacts.privacy}
                </a>
              }
            />
          )}
        </CardContent>
      </Card>

      {/* ═══════════════ Legal documents ═══════════════ */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-primary" />
            <CardTitle>Legal</CardTitle>
          </div>
          <CardDescription>
            Legal documents of {VENDOR.legalName}, the publisher of the
            software
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <LegalLink href={VENDOR.legal.imprint} label="Imprint (Impressum)" />
          <LegalLink
            href={VENDOR.legal.privacyPolicy}
            label="Privacy Policy (Datenschutzerklärung)"
          />
          {/* Terms and DPA are optional — shown only when an edition
              publishes them. */}
          {VENDOR.legal.terms && (
            <LegalLink
              href={VENDOR.legal.terms}
              label="Product Terms (Nutzungsbedingungen)"
            />
          )}
          {VENDOR.legal.dpa && (
            <LegalLink
              href={VENDOR.legal.dpa}
              label="Data Processing Agreement (AVV)"
            />
          )}
          <Separator className="my-3" />
          <p className="text-xs text-muted-foreground">{copyrightLine()}</p>
        </CardContent>
      </Card>

      {/* ═══════════════ Connected tenant ═══════════════ */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Server className="h-5 w-5 text-primary" />
            <CardTitle>Connected Tenant</CardTitle>
          </div>
          <CardDescription>
            Transparency about which tenant this instance is authenticated
            against and which Microsoft Graph permissions it may request
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <InfoRow label="Tenant Domain" value={tenantDomain} />
          <InfoRow
            label="Tenant ID"
            value={
              <span className="font-mono text-xs text-muted-foreground">
                {tenantId}
              </span>
            }
          />
          <div className="space-y-2">
            <p className="text-sm font-medium text-muted-foreground">
              Requested Graph Scopes
            </p>
            <div className="flex flex-wrap gap-1.5">
              {ALL_PERMISSION_SCOPES.map((entry) => (
                <Badge
                  key={entry.scope}
                  variant="outline"
                  className="font-mono text-[10px]"
                  title={`${entry.description} — used by ${entry.usedBy}`}
                >
                  {entry.scope}
                </Badge>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/** Two-column label/value row used throughout the About card */
function InfoRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[180px_1fr] items-start gap-4">
      <span className="text-sm font-medium text-muted-foreground">
        {label}
      </span>
      <span className="text-sm">{value}</span>
    </div>
  );
}

/** External link with arrow icon, opens in a new tab */
function ExternalLinkText({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-primary hover:underline"
    >
      {children}
      <ExternalLink className="h-3 w-3" />
    </a>
  );
}

/** Card row for a legal document link */
function LegalLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-between rounded-md border px-4 py-2.5 text-sm transition-colors hover:bg-muted"
    >
      <span>{label}</span>
      <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
    </a>
  );
}
