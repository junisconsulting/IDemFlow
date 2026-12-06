/**
 * Tenant-wide naming conventions configuration card, shown in
 * Settings → Governance.
 *
 * Four sections, one Save. That is not a layout choice: the backend
 * rebuilds namingConventions from a literal and fills anything the payload
 * omits from the shipped DEFAULTS rather than from the stored config, so
 * saving one section alone would silently reset the other three.
 */

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Tag, ShieldAlert, UserCheck } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { NamingConventionInput } from "@/components/settings/NamingConventionInput";
import { useAdminAccountSuffixPreview } from "@/hooks/useAdminAccountSuffixPreview";
import { useAccountDomain } from "@/hooks/useTenantDomain";
import { useSettings } from "@/contexts/SettingsContext";
import { GroupConventionEditor, validateGroupConvention } from "@/components/settings/GroupConventionEditor";
import { CaSchemaEditor, validateCaSchema } from "@/components/settings/CaSchemaEditor";
import type { NamingConventions } from "@/contexts/SettingsContext";
import type { GroupNamingConvention } from "@/types/group";
import type { CaNamingSchema } from "@/types/caGovernance";

// ── Validators ─────────────────────────────────────────────────────────

/** UPN-safe suffix: letters, digits, period, dash, underscore, tilde; 2–32 chars. */
const UPN_SUFFIX_RE = /^[a-z0-9.\-_~]{2,32}$/;

function validateAdminAccountSuffix(token: string): string | null {
  if (!UPN_SUFFIX_RE.test(token)) {
    return "Only lowercase letters, digits, '.', '-', '_', '~' allowed (2–32 chars).";
  }
  return null;
}

/** Same UPN-safe token rule as the suffixes, but an empty value is valid —
 *  it means "no external marking configured" (the feature stays off). */
function validateExternalPrefix(token: string): string | null {
  if (token === "") return null;
  return validateAdminAccountSuffix(token);
}

// ── Card ────────────────────────────────────────────────────────────────

export function NamingConventionsCard() {
  const { settings, saveNamingConventions } = useSettings();
  const tenantDomain = useAccountDomain("adminAccount").domain;

  // Local draft state so the admin can edit + cancel without affecting the
  // global settings until they hit Save. Initialised from the current
  // settings so the inputs always reflect the canonical state on first
  // render.
  const [adminSuffixes, setAdminSuffixes] = useState<string[]>(
    settings.namingConventions.adminAccount.suffixes,
  );
  const [externalPrefix, setExternalPrefix] = useState<string>(
    settings.namingConventions.externalAccount.prefix,
  );
  const [groupConvention, setGroupConvention] = useState<GroupNamingConvention | null>(
    settings.namingConventions.securityGroup,
  );
  const [caSchema, setCaSchema] = useState<CaNamingSchema | null>(
    settings.namingConventions.conditionalAccess,
  );
  const [isSaving, setIsSaving] = useState(false);

  // `namingConventions` is a SERVER_ONLY_KEY: it is absent from the cached
  // settings and arrives a moment later from GET /api/config. Seeding the
  // drafts at mount therefore captures the pre-load defaults, and a Save
  // after that writes them back over whatever was stored — for the two
  // convention objects that means posting null and destroying them.
  // Re-seed whenever the canonical value changes, which is exactly on load
  // and after a successful save. Edits typed inside that first moment are
  // discarded; losing a keystroke beats losing the stored convention.
  // Keyed on the serialised value, not the object: applyServerConfig builds
  // a fresh namingConventions on every settings save, including saves from
  // other cards on this page, and identity alone would discard an edit in
  // progress each time one of those ran.
  const canonical = JSON.stringify(settings.namingConventions);
  useEffect(() => {
    const n = JSON.parse(canonical) as NamingConventions;
    setAdminSuffixes(n.adminAccount.suffixes);
    setExternalPrefix(n.externalAccount.prefix);
    setGroupConvention(n.securityGroup);
    setCaSchema(n.conditionalAccess);
  }, [canonical]);

  const preview = useAdminAccountSuffixPreview(adminSuffixes);

  const externalPrefixError = validateExternalPrefix(externalPrefix);

  // Structural errors in either convention block the save outright: an
  // unparseable convention reaching the store would mark every group, or
  // every CA policy, in the tenant as a violation.
  const conventionErrors = useMemo(
    () => [
      ...(groupConvention ? validateGroupConvention(groupConvention) : []),
      ...(caSchema ? validateCaSchema(caSchema) : []),
    ],
    [groupConvention, caSchema],
  );

  const dirty = useMemo(
    () =>
      JSON.stringify(adminSuffixes) !==
        JSON.stringify(settings.namingConventions.adminAccount.suffixes) ||
      externalPrefix !== settings.namingConventions.externalAccount.prefix ||
      JSON.stringify(groupConvention) !==
        JSON.stringify(settings.namingConventions.securityGroup) ||
      JSON.stringify(caSchema) !==
        JSON.stringify(settings.namingConventions.conditionalAccess),
    [
      adminSuffixes,
      externalPrefix,
      groupConvention,
      caSchema,
      settings.namingConventions,
    ],
  );

  // All four sections go in one payload — see the file header.
  const handleSave = async () => {
    if (adminSuffixes.length === 0) {
      toast.error("At least one admin account suffix is required.");
      return;
    }
    setIsSaving(true);
    try {
      await saveNamingConventions({
        adminAccount: { suffixes: adminSuffixes },
        externalAccount: { prefix: externalPrefix },
        securityGroup: groupConvention,
        conditionalAccess: caSchema,
      });
      toast.success("Naming conventions saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setIsSaving(false);
    }
  };

  // Live UPN preview using the first suffix — that's what new accounts get.
  // Domain is the active tenant's configured admin-account domain (Settings →
  // Admin Onboarding, the initial onmicrosoft.com domain by default), so this
  // preview shows the actual UPN that will be created. Hidden while that
  // domain is unknown or unusable — creation fails closed then too.
  const previewUpn =
    adminSuffixes[0] && tenantDomain
      ? `firstname.lastname${adminSuffixes[0]}@${tenantDomain}`
      : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Tag className="h-4 w-4" />
          Naming Conventions
        </CardTitle>
        <CardDescription>
          Tenant-wide naming rules for admin accounts. Identity admins
          configure them here so creation flows, detection filters and drift
          checks apply the same convention everywhere. Settings are
          instance-wide: every connected tenant is held to the same rules.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-8">
        {/* ── Admin Accounts ─────────────────────────────────────── */}
        <section className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label className="flex items-center gap-2 text-sm font-medium">
                <ShieldAlert className="h-4 w-4 text-purple-600" />
                Admin Account UPN Suffixes
              </Label>
              <p className="text-xs text-muted-foreground max-w-2xl">
                One or more suffixes appended to the UPN local part. The{" "}
                <strong>first entry</strong> names new admin accounts;{" "}
                <strong>all entries</strong> recognise admin accounts before
                they hold a role, so you can migrate from a legacy suffix
                without losing sight of existing accounts. Accounts with a T0
                or T1 role count as admin accounts whatever their name.
              </p>
            </div>
          </div>

          <NamingConventionInput
            value={adminSuffixes}
            onChange={setAdminSuffixes}
            validate={validateAdminAccountSuffix}
            placeholder="Type a suffix and press Enter (e.g. _admin, _adm)"
            minItems={1}
            ariaLabel="Admin account UPN suffixes"
          />

          {previewUpn && (
            <div className="rounded-md bg-muted p-3 space-y-1">
              <div className="text-xs text-muted-foreground">
                New accounts will be created as:
              </div>
              <code className="text-sm font-mono break-all">{previewUpn}</code>
              {adminSuffixes.length > 1 && (
                <p className="text-xs text-muted-foreground pt-1">
                  Detection covers all {adminSuffixes.length} suffixes (
                  {adminSuffixes.map((s) => (
                    <code key={s} className="font-mono">
                      {s}
                    </code>
                  )).reduce<React.ReactNode[]>((acc, el, i) => {
                    if (i > 0) acc.push(", ");
                    acc.push(el);
                    return acc;
                  }, [])}
                  ).
                </p>
              )}
            </div>
          )}

          {/* Live tenant preview — counts users matching each suffix */}
          <AdminAccountPreview
            suffixes={adminSuffixes}
            counts={preview.counts}
            total={preview.total}
            isLoading={preview.isLoading}
            error={preview.error}
          />

        </section>

        {/* ── External Account Prefix ────────────────────────────── */}
        <section className="space-y-3">
          <div className="space-y-1">
            <Label
              htmlFor="externalPrefix"
              className="flex items-center gap-2 text-sm font-medium"
            >
              <UserCheck className="h-4 w-4 text-amber-600" />
              External Account Prefix
            </Label>
            <p className="text-xs text-muted-foreground max-w-2xl">
              A single token prepended to the UPN (followed by a period) when an
              admin account belongs to an <strong>external</strong> employee, so
              external identities are recognisable at a glance. Leave empty to
              disable — the &ldquo;external employee&rdquo; toggle in Create
              Admin Account stays greyed out until a prefix is set.
            </p>
          </div>

          <Input
            id="externalPrefix"
            value={externalPrefix}
            onChange={(e) => setExternalPrefix(e.target.value)}
            placeholder="e.g. external (leave empty to disable)"
            aria-label="External account UPN prefix"
            className={externalPrefixError ? "border-destructive" : undefined}
          />
          {externalPrefixError && (
            <p className="text-xs text-destructive">{externalPrefixError}</p>
          )}

          {!externalPrefixError && externalPrefix && previewUpn && (
            <div className="rounded-md bg-muted p-3 space-y-1">
              <div className="text-xs text-muted-foreground">
                External accounts will be created as:
              </div>
              <code className="text-sm font-mono break-all">
                {externalPrefix}.{previewUpn}
              </code>
            </div>
          )}
        </section>

        {/* ── Security Groups ────────────────────────────────────── */}
        <GroupConventionEditor value={groupConvention} onChange={setGroupConvention} />

        {/* ── Conditional Access ─────────────────────────────────── */}
        <CaSchemaEditor value={caSchema} onChange={setCaSchema} />

        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={
              !dirty ||
              isSaving ||
              adminSuffixes.length === 0 ||
              externalPrefixError !== null ||
              conventionErrors.length > 0
            }
            onClick={handleSave}
          >
            {isSaving && <Loader2 className="mr-2 h-3 w-3 animate-spin" />}
            Save Naming Conventions
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Preview block ──────────────────────────────────────────────────────

interface PreviewProps {
  suffixes: string[];
  counts: Record<string, number | null>;
  total: number | null;
  isLoading: boolean;
  error: string | null;
}

function AdminAccountPreview({ suffixes, counts, total, isLoading, error }: PreviewProps) {
  if (suffixes.length === 0) return null;

  if (error) {
    return (
      <Alert>
        <AlertDescription className="text-xs">{error}</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-medium text-muted-foreground">
          Currently in tenant:
        </span>
        {isLoading ? (
          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
        ) : (
          <span className="font-mono text-foreground">
            {total === null ? "—" : `${total} account${total === 1 ? "" : "s"} with ${suffixes.length === 1 ? "this suffix" : "these suffixes"}`}
          </span>
        )}
      </div>
      {!isLoading && suffixes.length > 1 && total !== null && (
        <div className="mt-1.5 flex flex-wrap gap-2 text-muted-foreground">
          {suffixes.map((suffix) => (
            <span key={suffix} className="font-mono">
              {suffix}: {counts[suffix] ?? "?"}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
