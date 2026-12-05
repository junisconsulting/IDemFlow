import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Palette, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useSettings } from "@/contexts/SettingsContext";

/**
 * Visual branding tokens applied to every notification mail.
 *
 * Severity colours (warning amber, danger red) are NOT exposed here on
 * purpose — they encode the meaning of the mail ("this app was
 * disabled" vs. "this account was deleted") and must not move with
 * the customer's primary brand colour. Admins who really want to
 * override severity edit the template body directly.
 *
 * Token resolution order matches the backend
 * (notification-templates.cjs::buildBrandVariables):
 *   1. Persisted value in notification-config.json (admin override)
 *   2. Shipped default (which is what `settings.brandResolved` exposes
 *      when no override is set)
 *
 * Empty local state means "use the default" — `saveNotificationConfig`
 * passes an empty string so the server clears the override. The
 * picker controls always *display* the resolved value (override or
 * default) so the admin sees what currently applies.
 */

// ── Email-safe font stacks ──────────────────────────────────
//
// Each stack starts with a webfont/system font and ends with the
// closest universally-installed fallback so Outlook desktop (which
// cannot load webfonts) renders something close to the intended look.
// The values are exactly what gets written into the mail's CSS
// `font-family` declaration — no Outlook-specific tricks needed.
const FONT_PRESETS: Array<{ value: string; label: string }> = [
  { value: "'Segoe UI Light',Arial,sans-serif", label: "Segoe UI Light (default heading)" },
  { value: "'Segoe UI',Arial,sans-serif", label: "Segoe UI" },
  { value: "Arial,sans-serif", label: "Arial (default body)" },
  { value: "Helvetica,Arial,sans-serif", label: "Helvetica" },
  { value: "Tahoma,Geneva,sans-serif", label: "Tahoma" },
  { value: "Verdana,Geneva,sans-serif", label: "Verdana" },
  { value: "'Trebuchet MS',Helvetica,sans-serif", label: "Trebuchet MS" },
  { value: "Georgia,'Times New Roman',serif", label: "Georgia (serif)" },
  { value: "'Times New Roman',Times,serif", label: "Times New Roman (serif)" },
  { value: "'Aptos','Segoe UI',Arial,sans-serif", label: "Aptos (Microsoft 365 default)" },
];

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Normalise a possibly-empty user-entered hex string to a full
 *  6-digit lowercase form so `<input type="color">` always accepts
 *  it. Returns the resolved-default value when the override is
 *  empty so the picker shows the current effective colour. */
function expandHex(value: string, fallback: string): string {
  const candidate = value.trim() || fallback;
  if (/^#[0-9a-fA-F]{3}$/.test(candidate)) {
    // Expand #abc → #aabbcc
    return (
      "#" +
      candidate
        .slice(1)
        .split("")
        .map((ch) => ch + ch)
        .join("")
        .toLowerCase()
    );
  }
  if (/^#[0-9a-fA-F]{6}$/.test(candidate)) return candidate.toLowerCase();
  return fallback.toLowerCase();
}

interface ColorRowProps {
  id: string;
  label: string;
  description: string;
  value: string;
  resolvedValue: string;
  onChange: (next: string) => void;
}

/** One row of: label + native colour-swatch picker + hex text input +
 *  reset-to-default button. The text input lets admins paste a brand
 *  hex from a style guide directly (Pantone/Material/Tailwind
 *  reference); the swatch is for ad-hoc adjustments. */
function ColorRow({
  id,
  label,
  description,
  value,
  resolvedValue,
  onChange,
}: ColorRowProps) {
  // Track validity inline so the admin sees the red border as they
  // type, instead of only after pressing Save. Empty is valid
  // (= "use default"); non-empty must match the hex pattern.
  const isValid = value.length === 0 || HEX_RE.test(value);
  // The colour-swatch picker can't render a blank value, so we feed
  // it the resolved default whenever the override is empty.
  const swatchValue = expandHex(value, resolvedValue);

  return (
    <div className="grid gap-2 sm:max-w-lg">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label} colour picker`}
          value={swatchValue}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-12 cursor-pointer rounded border border-input bg-transparent p-1"
        />
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
          placeholder={resolvedValue}
          className={`font-mono text-xs ${
            !isValid ? "border-red-500 focus-visible:ring-red-500" : ""
          }`}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onChange("")}
          disabled={value.length === 0}
          aria-label={`Reset ${label} to default`}
          title={`Reset to default (${resolvedValue})`}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {description}
        {value.length === 0 && (
          <>
            {" "}Currently using the shipped default{" "}
            <code className="rounded bg-muted px-1">{resolvedValue}</code>.
          </>
        )}
      </p>
      {!isValid && (
        <p className="text-xs text-red-600">
          Must be a 3- or 6-digit hex value (e.g. <code>#0066cc</code>) or empty to use the default.
        </p>
      )}
    </div>
  );
}

export function MailBrandingCard() {
  const { settings, saveNotificationConfig } = useSettings();
  const [isSaving, setIsSaving] = useState(false);

  // Local form state, seeded from the persisted settings. We keep the
  // override empty when the admin hasn't customised the field so an
  // explicit Save with no edits leaves the JSON in its "use default"
  // shape — the picker shows the resolved value via the swatch.
  const [brandPrimary, setBrandPrimary] = useState(settings.brandPrimary);
  const [brandPrimarySoftBg, setBrandPrimarySoftBg] = useState(settings.brandPrimarySoftBg);
  const [brandPageBg, setBrandPageBg] = useState(settings.brandPageBg);
  const [brandCardBg, setBrandCardBg] = useState(settings.brandCardBg);
  const [brandHeadingFont, setBrandHeadingFont] = useState(settings.brandHeadingFont);
  const [brandBodyFont, setBrandBodyFont] = useState(settings.brandBodyFont);
  const [brandCardRadius, setBrandCardRadius] = useState<number>(settings.brandCardRadius);
  const [brandTableBg, setBrandTableBg] = useState(settings.brandTableBg);
  const [brandBorderColor, setBrandBorderColor] = useState(settings.brandBorderColor);

  // Refresh local state whenever the server-canonical values change —
  // initial /api/config load or post-save round-trip. Comparing
  // resolved values would clobber unsaved edits, so we depend on the
  // raw override fields only (those update on /api/config too).
  useEffect(() => {
    setBrandPrimary(settings.brandPrimary);
    setBrandPrimarySoftBg(settings.brandPrimarySoftBg);
    setBrandPageBg(settings.brandPageBg);
    setBrandCardBg(settings.brandCardBg);
    setBrandHeadingFont(settings.brandHeadingFont);
    setBrandBodyFont(settings.brandBodyFont);
    setBrandCardRadius(settings.brandCardRadius);
    setBrandTableBg(settings.brandTableBg);
    setBrandBorderColor(settings.brandBorderColor);
  }, [
    settings.brandPrimary,
    settings.brandPrimarySoftBg,
    settings.brandPageBg,
    settings.brandCardBg,
    settings.brandHeadingFont,
    settings.brandBodyFont,
    settings.brandCardRadius,
    settings.brandTableBg,
    settings.brandBorderColor,
  ]);

  // Resolved values used by the live preview — override if set,
  // otherwise the server-provided default. Mirrors the backend's
  // buildBrandVariables() so the preview matches what gets sent.
  const previewTokens = useMemo(() => {
    const fallback = settings.brandResolved;
    return {
      brandPrimary: expandHex(brandPrimary, fallback.brandPrimary),
      brandPrimarySoftBg: expandHex(brandPrimarySoftBg, fallback.brandPrimarySoftBg),
      brandPageBg: expandHex(brandPageBg, fallback.brandPageBg),
      brandCardBg: expandHex(brandCardBg, fallback.brandCardBg),
      brandHeadingFont: brandHeadingFont || fallback.brandHeadingFont,
      brandBodyFont: brandBodyFont || fallback.brandBodyFont,
      brandCardRadius:
        brandCardRadius > 0 ? brandCardRadius : Number(fallback.brandCardRadius) || 6,
      brandTableBg: expandHex(brandTableBg, fallback.brandTableBg),
      brandBorderColor: expandHex(brandBorderColor, fallback.brandBorderColor),
    };
  }, [
    brandPrimary,
    brandPrimarySoftBg,
    brandPageBg,
    brandCardBg,
    brandHeadingFont,
    brandBodyFont,
    brandCardRadius,
    brandTableBg,
    brandBorderColor,
    settings.brandResolved,
  ]);

  // Any colour invalid → block save so the server doesn't reject
  // with a 400. The button is disabled rather than throwing so the
  // admin sees the inline red border first.
  const allColorsValid = [brandPrimary, brandPrimarySoftBg, brandPageBg, brandCardBg, brandTableBg, brandBorderColor].every(
    (v) => v.length === 0 || HEX_RE.test(v),
  );

  // "Dirty" detection — if nothing changed against the persisted
  // settings, the Save button stays disabled (avoids no-op round-trips).
  const isDirty =
    brandPrimary !== settings.brandPrimary ||
    brandPrimarySoftBg !== settings.brandPrimarySoftBg ||
    brandPageBg !== settings.brandPageBg ||
    brandCardBg !== settings.brandCardBg ||
    brandHeadingFont !== settings.brandHeadingFont ||
    brandBodyFont !== settings.brandBodyFont ||
    brandCardRadius !== settings.brandCardRadius ||
    brandTableBg !== settings.brandTableBg ||
    brandBorderColor !== settings.brandBorderColor;

  /** Persist the current overrides to /api/config. Empty strings/zero
   *  clear the override on the server so the shipped default applies
   *  again. */
  async function handleSave() {
    setIsSaving(true);
    try {
      await saveNotificationConfig({
        backendAuthMode: settings.backendAuthMode,
        notificationMailbox: settings.notificationMailbox,
        brandPrimary,
        brandPrimarySoftBg,
        brandPageBg,
        brandCardBg,
        brandHeadingFont,
        brandBodyFont,
        brandCardRadius,
        brandTableBg,
        brandBorderColor,
      });
      toast.success("Mail branding saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save mail branding.");
    } finally {
      setIsSaving(false);
    }
  }

  /** Reset every field to the shipped defaults in one click. */
  function handleResetAll() {
    setBrandPrimary("");
    setBrandPrimarySoftBg("");
    setBrandPageBg("");
    setBrandCardBg("");
    setBrandHeadingFont("");
    setBrandBodyFont("");
    setBrandCardRadius(0);
    setBrandTableBg("");
    setBrandBorderColor("");
  }

  // Body content is identical in both render modes — only the surrounding
  // wrapper (Card+Header vs. Section+H3) differs. Extracting it avoids
  // ~300 lines of duplicated JSX in the two return branches.
  const bodyContent = (
    <>
        {/* Outlook-fallback notice — the corner radius does not render
            in Outlook desktop, so admins who rely on Outlook-heavy
            users should not chase pixel-perfection here. */}
        <Alert className="border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
          <Palette className="h-4 w-4" />
          <AlertTitle>How these tokens render across mail clients</AlertTitle>
          <AlertDescription className="text-xs">
            <p className="mb-1">
              Colours and fonts apply consistently in Outlook (Classic, New &amp; Web), Gmail and
              Apple Mail.
            </p>
            <p>
              Corner radius is honoured everywhere <span className="font-medium">except</span>{" "}
              <span className="font-medium">Outlook Classic for Windows</span> (the legacy
              Word-based client), which renders cards as square. Microsoft is migrating users
              to New Outlook through 2025&ndash;2026, but expect some recipients to still be on
              Classic for the foreseeable future &mdash; brand identity should come from colour,
              not corner shape.
            </p>
          </AlertDescription>
        </Alert>

        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          {/* ── Left: editable token list ─────────────────────── */}
          <div className="space-y-5">
            <ColorRow
              id="brand-primary"
              label="Primary colour"
              description="CTA buttons, primary links, &quot;Why are we doing this?&quot; headings. Pick a colour with enough contrast against white text (the CTA button uses white labels)."
              value={brandPrimary}
              resolvedValue={settings.brandResolved.brandPrimary}
              onChange={setBrandPrimary}
            />

            <ColorRow
              id="brand-primary-soft-bg"
              label="Soft primary background"
              description="Background of the &quot;What you need to do&quot; callout block. Should be a desaturated, ~95% lightness version of the primary colour."
              value={brandPrimarySoftBg}
              resolvedValue={settings.brandResolved.brandPrimarySoftBg}
              onChange={setBrandPrimarySoftBg}
            />

            <ColorRow
              id="brand-page-bg"
              label="Page background"
              description="Canvas behind the mail card. Visible in Outlook desktop and Apple Mail; Gmail clips it."
              value={brandPageBg}
              resolvedValue={settings.brandResolved.brandPageBg}
              onChange={setBrandPageBg}
            />

            <ColorRow
              id="brand-card-bg"
              label="Card background"
              description="Inner card the mail content sits on. Almost always white — only change if your corporate identity uses a tinted card."
              value={brandCardBg}
              resolvedValue={settings.brandResolved.brandCardBg}
              onChange={setBrandCardBg}
            />

            <ColorRow
              id="brand-table-bg"
              label="Table/block background"
              description="Light background tint for app-detail tables and contact blocks. Helps visual hierarchy without using the primary brand colour."
              value={brandTableBg}
              resolvedValue={settings.brandResolved.brandTableBg}
              onChange={setBrandTableBg}
            />

            <ColorRow
              id="brand-border-color"
              label="Border/divider colour"
              description="Border color for table cells, horizontal rules, and card outlines. Often a neutral gray."
              value={brandBorderColor}
              resolvedValue={settings.brandResolved.brandBorderColor}
              onChange={setBrandBorderColor}
            />

            {/* Heading font — uses Select for the curated mail-safe
                presets. Free-text entry was deliberately omitted: a
                non-installed webfont silently falls back to Times in
                Outlook desktop which produces ugly mails. */}
            <div className="grid gap-2 sm:max-w-lg">
              <Label htmlFor="brand-heading-font">Heading font</Label>
              <div className="flex items-center gap-2">
                <Select
                  value={brandHeadingFont || settings.brandResolved.brandHeadingFont}
                  onValueChange={(v) => setBrandHeadingFont(v)}
                >
                  <SelectTrigger id="brand-heading-font">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FONT_PRESETS.map((preset) => (
                      <SelectItem key={preset.value} value={preset.value}>
                        {preset.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setBrandHeadingFont("")}
                  disabled={brandHeadingFont.length === 0}
                  aria-label="Reset heading font to default"
                  title="Reset to default"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Used for h2/h3 inside every notification mail. Webfonts are not loaded by
                Outlook Classic for Windows, so each preset includes a mail-safe system-font
                fallback that all clients ship.
              </p>
            </div>

            <div className="grid gap-2 sm:max-w-lg">
              <Label htmlFor="brand-body-font">Body font</Label>
              <div className="flex items-center gap-2">
                <Select
                  value={brandBodyFont || settings.brandResolved.brandBodyFont}
                  onValueChange={(v) => setBrandBodyFont(v)}
                >
                  <SelectTrigger id="brand-body-font">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FONT_PRESETS.map((preset) => (
                      <SelectItem key={preset.value} value={preset.value}>
                        {preset.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setBrandBodyFont("")}
                  disabled={brandBodyFont.length === 0}
                  aria-label="Reset body font to default"
                  title="Reset to default"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Used for paragraph text. Arial is the safest default because every mail client
                ships it.
              </p>
            </div>

            {/* Corner radius — native range input keeps the dependency
                surface small. 0 = "use server default" (currently 6
                from notification-templates.cjs::DEFAULT_BRAND_TOKENS). */}
            <div className="grid gap-2 sm:max-w-lg">
              <Label htmlFor="brand-card-radius">
                Card corner radius (px) — currently <code>{previewTokens.brandCardRadius}</code>
              </Label>
              <div className="flex items-center gap-3">
                <input
                  id="brand-card-radius"
                  type="range"
                  min={0}
                  max={16}
                  step={1}
                  value={brandCardRadius > 0 ? brandCardRadius : Number(settings.brandResolved.brandCardRadius) || 6}
                  onChange={(e) => setBrandCardRadius(Number(e.target.value))}
                  className="w-full accent-primary"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setBrandCardRadius(0)}
                  disabled={brandCardRadius === 0}
                  aria-label="Reset corner radius to default"
                  title={`Reset to default (${settings.brandResolved.brandCardRadius}px)`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Applied to the outer mail card and inner panels. Honoured in New Outlook,
                Outlook on the Web, Outlook for Mac, Gmail and Apple Mail. Only{" "}
                <span className="font-medium">Outlook Classic for Windows</span> renders square
                corners regardless &mdash; acceptable degradation; brand identity comes from
                colour, not radius. <span className="font-medium">0 means &quot;use the shipped default&quot;</span> —
                pick 1 for visually hard corners.
              </p>
            </div>
          </div>

          {/* ── Right: live preview ───────────────────────────── */}
          <div className="space-y-2">
            <Label>Live preview</Label>
            <div
              className="rounded-md border p-4"
              style={{ backgroundColor: previewTokens.brandPageBg }}
            >
              <div
                style={{
                  fontFamily: previewTokens.brandBodyFont,
                  backgroundColor: previewTokens.brandCardBg,
                  border: "1px solid #cbd5e1",
                  borderRadius: `${previewTokens.brandCardRadius}px`,
                  padding: 14,
                  color: "#333",
                  fontSize: 12,
                  lineHeight: 1.5,
                }}
              >
                {/* Severity sidebar — fixed amber to remind the admin
                    that severity colour is intentionally not part of
                    the brand palette. */}
                <div
                  style={{
                    borderLeft: "4px solid #d97706",
                    paddingLeft: 10,
                    marginBottom: 12,
                  }}
                >
                  <h2
                    style={{
                      fontFamily: previewTokens.brandHeadingFont,
                      color: "#d97706",
                      fontSize: 16,
                      margin: 0,
                    }}
                  >
                    Heading example
                  </h2>
                  <p style={{ margin: 0, color: "#666", fontSize: 11 }}>
                    Severity colours stay fixed
                  </p>
                </div>
                <p style={{ margin: "0 0 8px 0" }}>Hello recipient,</p>
                <p style={{ margin: "0 0 10px 0" }}>
                  This is how a notification mail will look with the chosen brand tokens.
                </p>
                {/* Primary CTA + soft callout — the two surfaces where
                    brandPrimary and brandPrimarySoftBg actually show. */}
                <div
                  style={{
                    backgroundColor: previewTokens.brandPrimarySoftBg,
                    borderLeft: `4px solid ${previewTokens.brandPrimary}`,
                    padding: "8px 10px",
                    margin: "8px 0",
                    borderRadius: "0 4px 4px 0",
                  }}
                >
                  <p
                    style={{
                      margin: 0,
                      fontWeight: 700,
                      color: previewTokens.brandPrimary,
                      fontSize: 12,
                    }}
                  >
                    What you need to do
                  </p>
                  <p style={{ margin: "4px 0 0 0", fontSize: 11 }}>
                    Open the resource and confirm the action.
                  </p>
                </div>
                <div style={{ textAlign: "center", margin: "12px 0" }}>
                  <span
                    style={{
                      display: "inline-block",
                      backgroundColor: previewTokens.brandPrimary,
                      color: "#fff",
                      padding: "8px 16px",
                      borderRadius: 4,
                      fontWeight: 700,
                      fontSize: 11,
                    }}
                  >
                    Primary CTA
                  </span>
                </div>
                <h3
                  style={{
                    fontFamily: previewTokens.brandHeadingFont,
                    color: previewTokens.brandPrimary,
                    fontSize: 13,
                    margin: "10px 0 4px 0",
                  }}
                >
                  Why are we doing this?
                </h3>
                <p style={{ margin: 0, fontSize: 11, color: "#444" }}>
                  Section headings and body text use the configured font stack.
                </p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Approximation — the real mail preview is available in the &quot;Email Templates&quot;
              card below via the <span className="font-medium">Preview</span> button (renders
              server-side with all variables substituted).
            </p>
          </div>
        </div>

        {/* Action row — the Save button is owned by the parent sub-tab's
            consolidated Save-changes bar, so only the Reset action
            remains here. */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleResetAll}
            disabled={
              brandPrimary.length === 0 &&
              brandPrimarySoftBg.length === 0 &&
              brandPageBg.length === 0 &&
              brandCardBg.length === 0 &&
              brandHeadingFont.length === 0 &&
              brandBodyFont.length === 0 &&
              brandCardRadius === 0 &&
              brandTableBg.length === 0 &&
              brandBorderColor.length === 0
            }
          >
            <RotateCcw className="h-4 w-4" />
            Reset all to defaults
          </Button>
        </div>
    </>
  );

  // Section header instead of Card chrome — the component lives inside a
  // sub-tab alongside other settings sections that share a single
  // consolidated Save-changes button.
  return (
    <section className="section-container">
      <div className="space-y-1.5">
        <h3 className="section-title flex items-center gap-2">
          <Palette className="h-4 w-4 text-primary" />
          Mail Branding
        </h3>
        <p className="text-sm text-muted-foreground">
          Match notification emails to your corporate identity. Colours, fonts and corner radius
          apply to every template — the logo is configured in the section above. Severity
          colours (warning amber, danger red) stay fixed so &quot;disabled&quot; and
          &quot;deleted&quot; mails remain visually distinct regardless of brand.
        </p>
      </div>
      {bodyContent}
      <div className="save-bar">
        <Button onClick={handleSave} disabled={!isDirty || !allColorsValid || isSaving}>
          {isSaving ? "Saving..." : "Save changes"}
        </Button>
      </div>
    </section>
  );
}
