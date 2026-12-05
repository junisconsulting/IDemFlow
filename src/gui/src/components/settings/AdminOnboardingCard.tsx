/**
 * Admin Onboarding configuration card, shown in Settings → Governance.
 *
 * Lets the identity admin set the lifetime of the Temporary Access Pass
 * issued during admin-account onboarding. The tenant's TAP authentication
 * method policy is read in the background and bounds the input — Entra
 * enforces that policy authoritatively at TAP creation time, so the range
 * shown here is what would actually be accepted. The onboarding mail
 * renders the same value via the {{tapValidFor}} placeholder.
 *
 * The setup-guide link is NOT configured here: it lives on the onboarding
 * template itself (Settings → Notifications → Content), because every
 * template can carry its own document link.
 *
 * Below that, the active tenant's account domains (AccountDomainTable): the
 * verified domain new admin accounts and new cloud-only users are created on.
 * They are stored per tenant, not instance-wide, so they have their own Save.
 */

import { useState } from "react";
import { toast } from "sonner";
import { KeyRound, Loader2 } from "lucide-react";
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
import { AccountDomainTable } from "@/components/settings/AccountDomainTable";
import { useSettings } from "@/contexts/SettingsContext";
import { useTapPolicy } from "@/hooks/useTapPolicy";

// Whole-hour fallback bounds when the tenant policy cannot be read —
// 1 h to 720 h (30 days) mirror the Entra platform limits for a TAP.
const FALLBACK_MIN_HOURS = 1;
const FALLBACK_MAX_HOURS = 720;

export function AdminOnboardingCard() {
  const { settings, saveNotificationConfig } = useSettings();
  const { policy, isLoading, error } = useTapPolicy();

  // Local draft (in hours) so the admin can edit without touching the
  // global settings until Save — same pattern as NamingConventionsCard.
  // Whole hours keep the "{{tapValidHours}} hours" mail copy exact.
  const [hoursDraft, setHoursDraft] = useState<string>(
    String(settings.tapLifetimeMinutes / 60),
  );
  const [isSaving, setIsSaving] = useState(false);

  // Whole-hour window derived from the tenant policy (minutes). Ceil the
  // minimum / floor the maximum so every selectable hour value lies fully
  // inside the policy range.
  const minHours = policy
    ? Math.max(1, Math.ceil(policy.minimumLifetimeInMinutes / 60))
    : FALLBACK_MIN_HOURS;
  const maxHours = policy
    ? Math.floor(policy.maximumLifetimeInMinutes / 60)
    : FALLBACK_MAX_HOURS;
  // Pathological edge: a policy window entirely below one hour (e.g. max
  // 30 min) cannot be satisfied with a whole-hour value at all.
  const noWholeHourFits = maxHours < minHours;

  const hoursValue = Number(hoursDraft);
  const validationError =
    !Number.isInteger(hoursValue) || hoursValue < 1
      ? "Enter a whole number of hours."
      : hoursValue < minHours || hoursValue > maxHours
        ? `Must be between ${minHours} and ${maxHours} hours.`
        : null;

  const dirty = hoursValue * 60 !== settings.tapLifetimeMinutes;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      // Partial PUT — the backend merges omitted fields from the persisted
      // config. Required envelope fields mirror the current settings.
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        tapLifetimeMinutes: hoursValue * 60,
      });
      toast.success("Onboarding TAP lifetime saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-4 w-4" />
          Admin Onboarding
        </CardTitle>
        <CardDescription>
          How long the Temporary Access Pass sent to a new admin
          account&rsquo;s owner stays valid. The allowed range is capped by
          the <strong>active tenant&rsquo;s</strong> TAP authentication
          method policy; the onboarding mail shows the configured duration.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="tapLifetimeHours" className="text-sm font-medium">
            Temporary Access Pass lifetime
          </Label>
          <div className="flex items-center gap-2">
            <Input
              id="tapLifetimeHours"
              type="number"
              min={minHours}
              max={maxHours}
              step={1}
              value={hoursDraft}
              onChange={(e) => setHoursDraft(e.target.value)}
              aria-label="TAP lifetime in hours"
              className={`w-28 ${validationError ? "border-destructive" : ""}`}
            />
            <span className="text-sm text-muted-foreground">hours</span>
          </div>
          {validationError && (
            <p className="text-xs text-destructive">{validationError}</p>
          )}
        </div>

        {/* Tenant policy range — advisory display; Entra enforces it at
            TAP creation time. */}
        {isLoading ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            Reading the tenant&rsquo;s TAP policy…
          </p>
        ) : error ? (
          <p className="text-xs text-muted-foreground">
            Could not read the tenant&rsquo;s TAP policy — the allowed range
            cannot be shown. Values outside the tenant policy are rejected by
            Entra when the pass is created.
          </p>
        ) : policy ? (
          <>
            <p className="text-xs text-muted-foreground">
              Tenant policy allows {policy.minimumLifetimeInMinutes}–
              {policy.maximumLifetimeInMinutes} minutes
              {!noWholeHourFits && ` (${minHours}–${maxHours} hours)`}.
            </p>
            {policy.state === "disabled" && (
              <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                <AlertDescription className="text-xs">
                  The Temporary Access Pass method is disabled in this tenant.
                  Onboarding cannot issue a TAP until it is enabled in the
                  authentication method policy. The lifetime can still be
                  saved — it applies to every tenant managed from here.
                </AlertDescription>
              </Alert>
            )}
            {noWholeHourFits && (
              <p className="text-xs text-destructive">
                The tenant policy only allows lifetimes under one hour — no
                whole-hour value fits. Widen the policy&rsquo;s maximum
                lifetime to configure the onboarding TAP here.
              </p>
            )}
          </>
        ) : null}

        {/* The setup-guide link lives on the template, not here — one
            link per template, editable where the mail itself is edited. */}
        <p className="text-xs text-muted-foreground">
          The link to the setup guide is set on the onboarding mail itself:{" "}
          <strong>Settings → Notifications → Content</strong> → &ldquo;Your
          new admin account is ready&rdquo; → <strong>Document link</strong>.
        </p>

        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={!dirty || isSaving || validationError !== null || noWholeHourFits}
            onClick={handleSave}
          >
            {isSaving && <Loader2 className="mr-2 h-3 w-3 animate-spin" />}
            Save
          </Button>
        </div>

        <AccountDomainTable />
      </CardContent>
    </Card>
  );
}
