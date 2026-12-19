/**
 * Notification email templates — storage, defaults, and variable substitution.
 *
 * Admins can edit these templates from the Settings page. Each template has
 * a subject line and an HTML body with Mustache-style {{variables}} that are
 * replaced server-side at send time. Variables keep owner notifications
 * consistent with the data the admin sees in the UI (no raw GUIDs).
 */

const fs = require("fs");
const { readJsonOr, writeJsonAtomic } = require("./store.cjs");
const path = require("path");
const {
  renderStandardLayout,
  STANDARD_CONTENT,
} = require("./notification-layout.cjs");

// Admin-mutable template overrides — written here when an admin edits a
// template. Honours DATA_DIR (mounted volume in container deployments) so
// edits survive container recreation; defaults to the app dir otherwise.
const TEMPLATES_PATH = path.join(
  process.env.DATA_DIR || __dirname,
  "notification-templates.json",
);

// ── Customer logo size ──────────────────────────────────────
//
// The box the customer logo block is fitted into lives in
// customer-logo.cjs (mailLogoSize), because the send function sizes the
// attached logo with the same rule; the CSS max-height/max-width caps
// below repeat the box for clients that honour CSS.
//
// Sized as a restrained signature-adjacent mark, NOT a banner:
// the logo competes for visual weight with a ~13 px footer text, so
// staying close to ~40 px keeps it subtle. Logos with built-in
// whitespace effectively render smaller than the cap; the Mail
// Branding preview in Settings shows the final size so admins can
// trim padded assets before saving.
const {
  MAIL_LOGO_HEIGHT_PX: TARGET_LOGO_HEIGHT_PX,
  MAIL_LOGO_MAX_WIDTH_PX: MAX_LOGO_WIDTH_PX,
  mailLogoSize,
} = require("./customer-logo.cjs");

// ── Mail branding tokens ────────────────────────────────────
//
// Visual tokens that admins can override from Settings → Mail Branding
// so notification mails match the customer's corporate identity (logo
// already exists via {{logoBlock}}; this covers the *typographic and
// chromatic* surface that an HTML logo cannot carry on its own).
//
// Severity colors (warning amber, danger red) deliberately stay
// hardcoded inside each template body — they encode *meaning*
// ("this app was disabled" vs. "this account was deleted") and must
// not move with the customer's primary brand color. The admin can
// still override them by editing a single template body — they are
// just not exposed as global tokens.
//
// Token resolution order at every render site:
//   1. Admin-configured value in notification-config.json (verbatim)
//   2. Default below (matches the look of the shipped templates so
//      tenants that never visit the Branding card see no visual
//      change after this rollout)
const DEFAULT_BRAND_TOKENS = {
  // Primary brand color — used for CTA buttons, primary links,
  // "Why are we doing this?" headings, and the left-border of the
  // "What you need to do" callout. The shipped default `#0066cc` is
  // the same blue the templates carried before tokens existed.
  brandPrimary: "#0066cc",
  // Soft tint of the primary color used as the background of the
  // primary callout block. Should be a desaturated, ~95% lightness
  // version of `brandPrimary` so the contrast against `#444` text
  // remains WCAG-AA compliant.
  brandPrimarySoftBg: "#f0f7ff",
  // Outer page canvas — what fills the viewport outside the mail
  // card. Most clients (Gmail, Outlook web) actually clip this
  // away, but Outlook desktop and Apple Mail honor it.
  brandPageBg: "#f4f6f8",
  // Inner card background — fills the centered 680px-wide content
  // block. Almost always `#ffffff`; admins can override if the
  // corporate identity uses a tinted card background.
  brandCardBg: "#ffffff",
  // Font stack for h2/h3 headings inside the mail. Must include a
  // mail-safe fallback because Outlook desktop ignores webfonts.
  brandHeadingFont: "'Segoe UI Light',Arial,sans-serif",
  // Font stack for the body. Same fallback constraints as headings.
  brandBodyFont: "Arial,sans-serif",
  // Border-radius applied to the outer card and inner panels.
  // Outlook desktop renders this as a square corner regardless —
  // acceptable degradation, since the radius mostly matters in
  // Gmail/Apple Mail/iOS where it does render. Stored as a number
  // (the template body appends `px`).
  brandCardRadius: 6,
  // Structural table/block background — light tint behind app-detail
  // tables and the contact block. Previously hardcoded `#f1f5f9`.
  brandTableBg: "#f1f5f9",
  // Border/divider color — table cell borders, horizontal rules,
  // card outline. Previously hardcoded `#cbd5e1`.
  brandBorderColor: "#cbd5e1",
};

/**
 * Build the variable map of brand tokens that gets merged into every
 * notification mail render. Sanitises input so a malformed config
 * value cannot poison the rendered HTML — strings are trimmed and
 * fall back to the default when empty; numeric radius is coerced
 * and clamped to non-negative integers.
 *
 * Called from every dispatch site (server.cjs render/test-send/
 * lifecycle-notify endpoints, automation-engine.cjs notify-owners
 * step) so a single config edit propagates everywhere.
 */
function buildBrandVariables(config = {}) {
  const str = (value, fallback) =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;

  // Treat 0 (and missing/invalid values) as "use default" because the
  // persisted config seeds brandCardRadius to 0 on first run and the
  // Settings UI uses 0 as its "reset" sentinel. Admins who genuinely
  // want hard corners can set the slider to 1 — visually
  // indistinguishable from 0 across all major mail clients.
  const radiusRaw = Number(config.brandCardRadius);
  const radius =
    Number.isFinite(radiusRaw) && radiusRaw > 0
      ? Math.round(radiusRaw)
      : DEFAULT_BRAND_TOKENS.brandCardRadius;

  return {
    brandPrimary: str(config.brandPrimary, DEFAULT_BRAND_TOKENS.brandPrimary),
    brandPrimarySoftBg: str(config.brandPrimarySoftBg, DEFAULT_BRAND_TOKENS.brandPrimarySoftBg),
    brandPageBg: str(config.brandPageBg, DEFAULT_BRAND_TOKENS.brandPageBg),
    brandCardBg: str(config.brandCardBg, DEFAULT_BRAND_TOKENS.brandCardBg),
    brandHeadingFont: str(config.brandHeadingFont, DEFAULT_BRAND_TOKENS.brandHeadingFont),
    brandBodyFont: str(config.brandBodyFont, DEFAULT_BRAND_TOKENS.brandBodyFont),
    brandCardRadius: String(radius),
    brandTableBg: str(config.brandTableBg, DEFAULT_BRAND_TOKENS.brandTableBg),
    brandBorderColor: str(config.brandBorderColor, DEFAULT_BRAND_TOKENS.brandBorderColor),
  };
}

// ── Email signature ──────────────────────────────────────────
//
// The team name that signs the closing of every notification mail
// ("Thank you for your cooperation, <teamName>"). Exposed as a
// {{teamName}} variable consumed by:
//   - the envelope footer (DEFAULT_ENVELOPE_BODY below)
//   - the shipped default template bodies in notification-layout.cjs's
//     STANDARD_CONTENT (e.g. "Contact the {{teamName}} to reactivate…")
//
// Admins set this in Settings → Notifications → Content. Empty string
// falls back to "IAM Team" so an unconfigured tenant keeps the
// historical wording.

/** Fallback used when no team name is configured. */
const DEFAULT_TEAM_NAME = "IAM Team";

/**
 * Resolve the team name from a notification-config object. Treats
 * whitespace-only strings as "empty" so a config that accidentally
 * holds " " still falls back to the default rather than rendering a
 * blank signature.
 */
function resolveTeamName(config = {}) {
  const value = config && config.teamName;
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return DEFAULT_TEAM_NAME;
}

// ── Vendor attribution ──────────────────────────────────────
//
// The "Powered by" footer names the product in text only. A product mark
// would add an inline attachment to every mail of every instance (Outlook
// desktop strips data: URIs, and a remote image would be requested from
// the vendor's host on every opened mail).
const PRODUCT_NAME = "IDemFlow";

// ── Built-in default templates ──────────────────────────────

/**
 * Envelope template — the outer chrome shared by all notification emails.
 *
 * Contains DOCTYPE, html/head/body structure, and the card layout with
 * logo block header and footer. The {{mailBody}} slot is replaced with
 * the inner-body template content (the actual notification payload).
 *
 * This two-layer approach ensures that:
 * - The outer structure (card radius, borders, background colors) stays
 *   consistent across all notification types
 * - Brand tokens propagate everywhere: a change to brandCardRadius applies
 *   to all emails immediately
 * - New notification types only need to write the inner body (no envelope
 *   duplication)
 * - Admins can still customize the inner body per notification type while
 *   keeping structural elements intact
 */
const DEFAULT_ENVELOPE_BODY = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <!-- width=device-width tells mobile mail clients to lay the mail out at
       the real screen width instead of an assumed desktop width. -->
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <!-- Mobile responsiveness. Honored by mobile mail clients (iOS Mail,
       Gmail app, Outlook mobile, Apple Mail). Outlook desktop ignores
       <style> blocks and keeps the inline desktop layout as the fallback,
       which is the intended behavior. -->
  <style>
    @media only screen and (max-width: 600px) {
      /* Reclaim horizontal space on phones — the 20px/28px desktop
         padding leaves data tables too little room on a narrow screen. */
      .idf-body { padding: 10px !important; }
      .idf-card { padding: 18px !important; }
      /* Footer stacks vertically on phones: signature first at full
         card width, logo on its own row below — still right-aligned,
         but no longer competing with the signature for horizontal
         space. Side-by-side does NOT work reliably on mobile because
         Outlook Mobile (and Gmail with text-scaling) clamps small
         font-sizes up to a readable minimum (~14 px), which makes the
         "Sent on …" line wider than any side-by-side signature column
         we can carve out. The TR is forced to block too so the cells
         flow naturally instead of inheriting the table's row layout. */
      .idf-footer-row { display: block !important; width: 100% !important; }
      .idf-footer-signature {
        display: block !important;
        width: 100% !important;
        padding-left: 0 !important;
        padding-bottom: 10px !important;
      }
      .idf-footer-logo {
        display: block !important;
        width: 100% !important;
        padding-left: 0 !important;
        text-align: right !important;
      }
      /* Facts tables: stack each row so the label sits above its value.
         A two-column split on a ~300px screen crushes the value column
         until even short words break one letter per line. */
      .idf-facts, .idf-facts tbody, .idf-facts tr,
      .idf-fact-label, .idf-fact-value {
        display: block !important;
        width: 100% !important;
        /* border-box: the cells have horizontal padding, so a content-box
           width:100% would push their border-bottom divider line past
           the table's right edge. */
        box-sizing: border-box !important;
      }
      .idf-fact-label {
        border-bottom: 0 !important;
        padding: 10px 14px 0 14px !important;
        font-size: 11px !important;
        text-transform: uppercase !important;
        letter-spacing: 0.4px !important;
      }
      .idf-fact-value {
        padding: 2px 14px 12px 14px !important;
        font-weight: 600 !important;
      }
      /* Customer logo on mobile is explicitly capped to ~28 px tall —
         the stacked row gives it the full card width to work with, so
         without this cap a square-ish logo would scale up beyond the
         desktop size. height:auto preserves the aspect ratio from the
         inline width/height HTML attrs. */
      .idf-logo {
        max-height: 28px !important;
        width: auto !important;
        height: auto !important;
      }
    }
  </style>
</head>
<body class="idf-body" style="font-family:{{brandBodyFont}};font-size:13pt;line-height:1.5;color:#333;margin:0;padding:20px;background-color:{{brandPageBg}};">
  <div class="idf-card" style="max-width:680px;overflow-wrap:break-word;margin:0 auto;border:1px solid {{brandBorderColor}};border-radius:{{brandCardRadius}}px;background-color:{{brandCardBg}};padding:28px;">

    {{mailBody}}

    <!-- Footer -->
    <div style="margin-top:22px;padding-top:14px;border-top:1px solid {{brandBorderColor}};font-size:11px;color:#888;">
      <p style="margin:0 0 12px 0;">If you have any questions or need help, feel free to contact us.</p>
      <!-- Signature + logo as a 2-column table on desktop, stacked on
           mobile (see .idf-footer-* media-query overrides above).
           align="right" + valign="bottom" are HTML4 attributes (not CSS)
           because Outlook Classic for Windows ignores text-align /
           margin-left:auto on a wrapping div. Desktop cell width 200px
           reserves enough room for a logo at max-width:180px plus 14px
           padding without crowding the signature on the left. -->
      <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:12px 0 0 0;">
        <tr class="idf-footer-row">
          <td valign="bottom" class="idf-footer-signature" style="font-size:11px;color:#888;word-break:break-word;overflow-wrap:break-word;">
            Thank you for your cooperation,<br><b>{{teamName}}</b><br><br>Sent on {{notificationDate}} from {{senderMailbox}}
          </td>
          <td valign="bottom" align="right" width="200" class="idf-footer-logo" style="font-size:11px;color:#888;padding-left:14px;width:200px;">
            {{logoBlock}}
          </td>
        </tr>
      </table>
    </div>
  </div>
</body>
</html>`;

/**
 * Variable registry — the single catalogue of every content variable an
 * automation can supply to a template. Defined ONCE here; templates no
 * longer carry their own `variables` array. Per template the list is
 * DERIVED from the {{tokens}} actually present in its subject + content
 * (see `deriveVariables`), so the editor's variable palette always
 * matches what the template really uses and can never drift.
 *
 * Adding a variable for a new automation = one entry here.
 *
 * Layout-internal tokens (brand colours, {{contactBlock}}, {{logoBlock}},
 * {{notificationDate}}, {{senderMailbox}}) are deliberately NOT in this
 * registry — the admin never types them into content; the render path
 * injects them separately. Envelope preview samples live in
 * `LAYOUT_SAMPLE_VARS`.
 */
const VARIABLE_REGISTRY = {
  // ── Recipient ──────────────────────────────────────────────
  ownerName: { sample: "Jane Doe", description: "Display name of the recipient (app / device owner)" },
  ownerEmail: { sample: "jane.doe@example.com", description: "Email address of the recipient" },
  sponsorName: { sample: "Maria Schmidt", description: "Display name of the guest's sponsor (manager)" },
  sponsorEmail: { sample: "maria.schmidt@yourdomain.com", description: "Email address of the sponsor" },
  // ── App registration ───────────────────────────────────────
  appName: { sample: "HR Portal API", description: "Display name of the app registration" },
  objectId: { sample: "8a1b2c3d-9876-5432-fedc-ba0987654321", description: "Directory object ID of the app registration" },
  appDescription: { sample: "API backing the HR self-service portal", description: "Description entered at creation time" },
  tagsList: { sample: "environment: prod, team: hr", description: "Comma-separated key/value tags entered at creation time" },
  appId: { sample: "3f4c9b2e-1234-5678-abcd-ef0123456789", description: "Client ID (appId) of the app" },
  signInAudience: { sample: "AzureADMyOrg", description: "Sign-in audience of the app" },
  daysSinceCreation: { sample: "620", description: "Days since the app was created" },
  inactivityThresholdDays: { sample: "180", description: "Configured inactivity threshold from the cleanup automation" },
  // ── Enterprise app ─────────────────────────────────────────
  publisherName: { sample: "Contoso Ltd", description: "Publisher of the enterprise app (or '—')" },
  // ── Guest account ──────────────────────────────────────────
  guestName: { sample: "Alex Johnson", description: "Display name of the guest account" },
  guestEmail: { sample: "alex.johnson@external.com", description: "Email address or UPN of the guest" },
  daysPending: { sample: "35", description: "Days the invitation stayed in the pending-acceptance state" },
  pendingThresholdDays: { sample: "28", description: "Configured invitation-acceptance window in days" },
  // ── Device ─────────────────────────────────────────────────
  deviceName: { sample: "DESKTOP-ABC123", description: "Display name of the device" },
  deviceId: { sample: "a1b2c3d4-5678-90ab-cdef-1234567890ab", description: "Hardware device ID (GUID)" },
  operatingSystem: { sample: "Windows", description: "Operating system of the device" },
  lastSeenDate: { sample: "2026-03-15", description: "Date of the device's last activity (or 'Never')" },
  daysSinceLastSeen: { sample: "45 days ago", description: "How long ago the device was last active ('today', '45 days ago'; empty when there is no date)" },
  // ── Group ──────────────────────────────────────────────────
  groupName: { sample: "grp-spo-projecthub-member", description: "Display name of the group" },
  groupId: { sample: "c7e4d2f1-0a9b-4c3d-8e7f-2b1a0c9d8e7f", description: "Directory object ID of the group" },
  groupType: { sample: "Security", description: "Group category — Security, Microsoft 365 or Distribution" },
  groupDescription: { sample: "Read access to HR reporting", description: "Description of the group (or '—')" },
  memberCount: { sample: "14", description: "Number of direct members the group had when it was deleted" },
  // ── Dates & lifecycle (shared across resource types) ───────
  createdDate: { sample: "2024-03-20", description: "Date the resource was created / invited" },
  lastActivityDate: { sample: "2025-11-03", description: "Date of last sign-in activity (or 'Never')" },
  lastSignInDate: { sample: "2025-10-12", description: "Date of the last sign-in (or 'Never'; 'Unknown' when it could not be read)" },
  daysInactive: { sample: "157 days ago", description: "How long ago the last sign-in was ('today', '157 days ago'; empty when the date is 'Never' or 'Unknown')" },
  deletionDate: { sample: "2026-07-08", description: "Date the resource is permanently deleted / purged" },
  deletionGracePeriodDays: { sample: "90", description: "Days between disable and permanent deletion" },
  gracePeriodDays: { sample: "30", description: "Grace period in days before permanent deletion" },
  portalLink: { sample: "https://entra.microsoft.com/", description: "Direct link to the resource in the Microsoft Entra admin center" },
  // ── Tenant identity (Settings → Notifications → Content) ───
  // teamName straddles layout-internal and content: the render path
  // always injects it (so the envelope footer signature is filled even
  // for admin-edited bodies that never reference it), AND admin-edited
  // template bodies can reference {{teamName}} explicitly — e.g.
  // "Contact the {{teamName}} to reactivate this account."
  teamName: {
    sample: "IAM Team",
    description: "Display name of the team that signs notification mails (Settings → Notifications → Content → Email signature). Falls back to 'IAM Team' if not configured.",
  },
  // ── Admin account onboarding (Temporary Access Pass) ───────
  adminUpn: { sample: "max.mustermann_admin@contoso.com", description: "Sign-in name (UPN) of the newly created admin account" },
  tapValue: { sample: "A1B2-C3D4", description: "Temporary Access Pass value used for first sign-in" },
  tapValidHours: { sample: "8", description: "Hours the Temporary Access Pass remains valid" },
  adminSetupUrl: {
    sample: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?…",
    description:
      "One-click link into My Sign-Ins with the new admin account pre-selected. Built automatically from {{adminUpn}} — nothing to configure. Empty (and the button dropped) when no admin UPN is known.",
  },
  tapValidFor: {
    sample: "8 hours",
    description:
      "How long the Temporary Access Pass remains valid, as readable text ('8 hours', '30 days'). Prefer this over {{tapValidHours}} in copy — a 30-day pass reads as '720 hours' otherwise.",
  },
  // ── Baseline drift report ──────────────────────────────────
  tenantLabel: { sample: "Contoso", description: "Display name of the tenant the baseline check, Permission Watch or tenant documentation ran against" },
  tenantId: { sample: "00000000-0000-0000-0000-000000000000", description: "ID of the tenant the baseline check ran against, shown below its name" },
  driftHeadline: {
    sample: "3 open findings · 1 new",
    description: "One-line result of the baseline check: open findings, failed checks, and what changed since the previous check. Plain text, also used in the subject",
  },
  driftCategoriesBlock: {
    sample:
      '<p style="margin:18px 0 8px 0;font-size:12px;font-weight:bold;letter-spacing:0.6px;color:#374151;text-transform:uppercase;">Needs action</p>' +
      '<div style="border:1px solid #e5e7eb;border-left:4px solid #dc2626;border-radius:0 4px 4px 0;padding:10px 14px;margin:0 0 10px 0;font-size:13px;">' +
      '<p style="margin:0;"><b>Tenant Authorization</b> <span style="background:#fee2e2;color:#991b1b;border-radius:3px;padding:1px 6px;font-size:11px;font-weight:bold;text-transform:uppercase;">critical</span></p>' +
      '<p style="margin:2px 0 0 0;color:#6b7280;font-size:12px;">Posture: Hardened</p>' +
      '<p style="margin:8px 0 0 0;">Tenant Authorization Policy<br><span style="color:#6b7280;font-size:12px;">critical · 1 finding · since 2026-09-30 10:15 UTC</span></p></div>' +
      '<p style="margin:18px 0 8px 0;font-size:12px;font-weight:bold;letter-spacing:0.6px;color:#374151;text-transform:uppercase;">Matches baseline</p>' +
      '<div style="border:1px solid #e5e7eb;border-left:4px solid #16a34a;border-radius:0 4px 4px 0;padding:10px 14px;margin:0 0 10px 0;font-size:13px;">' +
      '<p style="margin:0;"><b>Conditional Access</b> <span style="background:#dcfce7;color:#166534;border-radius:3px;padding:1px 6px;font-size:11px;font-weight:bold;text-transform:uppercase;">compliant</span></p>' +
      '<p style="margin:2px 0 0 0;color:#6b7280;font-size:12px;">Posture: Tenant-defined</p></div>',
    description:
      "Per-category result of the baseline check, pre-rendered as cards in three groups: Needs action (worst severity first, every drifted check with since when it drifts), Check failed (with the reason) and Matches baseline (a green card per category whose checks all match). Names categories and checks only — never setting values or policy names",
  },
  driftOverviewUrl: {
    sample: "https://idemflow.contoso.com/configuration",
    description:
      "The Drift Overview in IDemFlow, built from Settings → Notifications & Communication → Content → IDemFlow URL. Left empty there, the button is dropped",
  },
  // ── Tenant Documentation ───────────────────────────────────
  docsStatusTitle: {
    sample: "The tenant documentation could not be updated",
    description: "Title of the Tenant Documentation mail for this event: the job failed, or it works again. Plain text, also used in the subject",
  },
  docsStatusSummary: {
    sample:
      "The last run of the Tenant Documentation job failed, so the repository still holds the documentation of the last successful run. You get one more mail when a run succeeds again.",
    description: "What happened, in one or two sentences, for the event of the Tenant Documentation mail. Fixed text, no detail",
  },
  // ── Hard Deletion Protection ───────────────────────────────
  hdpHeadline: {
    sample: "4 objects protected · 1 failure",
    description: "Result of the Hard Deletion Protection run in one line: how many objects were protected and how many writes failed. Plain text, also used in the subject",
  },
  hdpCountsBlock: {
    sample:
      '<table style="border-collapse:collapse;font-size:13px;"><tr><th style="text-align:left;padding-right:12px;">Object type</th><th style="padding-right:12px;">Protected</th><th>Failed</th></tr><tr><td>Users</td><td>3</td><td>0</td></tr><tr><td>Service principals</td><td>1</td><td>1</td></tr></table>',
    description: "Protected and failed objects per object type, pre-rendered as a table. Counts only, never object names",
  },
  jobHistoryUrl: {
    sample: "https://idemflow.contoso.com/automations/auto-1760000000000?tab=history",
    description:
      "The job's run history in IDemFlow, built from Settings → Notifications & Communication → Content → IDemFlow URL. Left empty there, the button is dropped",
  },
  // ── Permission Watch ───────────────────────────────────────
  watchName: { sample: "Graph T0 → Security Team", description: "Name of the Permission Watch automation that sent the mail" },
  watchHeadline: {
    sample: "New holder of a watched permission",
    description:
      "Title of the watch's mail for this event: a new holder, the watch active, not working, or working again. Plain text",
  },
  watchBlock: {
    sample:
      "<b>Who:</b> <b>Deploy Pipeline</b> · Application · 1a2b3c4d-… · Open in Entra<br><b>Got:</b> RoleManagement.ReadWrite.Directory T0 Application permission<br><b>How:</b> Direct · Active<br><b>Granted by:</b> admin@contoso.com on 2026-09-30 10:00 UTC",
    description:
      "Details of the run, pre-rendered: one card per new holder (who, what they got, how, who granted it), and what could not be read",
  },
  // ── App Owner Attestation ──────────────────────────────────
  appCount: { sample: "2", description: "Number of app registrations the owner is asked about in this mail" },
  deadlineDate: { sample: "2026-11-16", description: "Last day (UTC) the owners of the attestation campaign can answer" },
  appListBlock: {
    sample:
      "<p>(the campaign's app registrations, as a table — the preview builds it like the mail)</p>",
    description:
      "The app registrations of the mail, pre-rendered as a table: per app its name, appId, the multi-tenant note where it applies, a link to the app in Microsoft Entra and, in the identity-team mails, its owners and why they cannot be asked (the deadline report groups them into deactivated and still open)",
  },
  consequenceText: {
    sample:
      "Apps that no owner confirms by 2026-11-16 are deactivated on 2026-11-17. Any owner can reactivate a deactivated app in Microsoft Entra.",
    description:
      "What happens to apps nobody confirms: deactivated the day after the deadline, or — with the job's 'Deactivate when nobody answers' switched off — reported to the identity team",
  },
  attestationUrl: {
    sample: "https://idemflow.contoso.com/me/apps",
    description:
      "The IDemFlow page where owners answer, built from Settings → Notifications & Communication → Content → IDemFlow URL",
  },
  intervalMonths: { sample: "6", description: "Months between two attestation campaigns" },
  unreachableCount: { sample: "2", description: "Number of app registrations without an owner who can be reached by mail" },
  campaignStart: { sample: "2026-10-17", description: "Start date (UTC) of the attestation campaign" },
  keptCount: { sample: "41", description: "Number of app registrations an owner confirmed as still needed" },
  deactivatedByOwnerCount: { sample: "7", description: "Number of app registrations an owner answered 'not needed' for, deactivating them" },
  deactivatedNoAnswerCount: { sample: "5", description: "Number of app registrations the job deactivated because nobody confirmed them" },
  openCount: {
    sample: "3",
    description: "Number of app registrations without an answer that were not deactivated: nobody could be asked, or deactivation is off",
  },
  campaignUrl: {
    sample: "https://idemflow.contoso.com/automations/auto-1760000000000?tab=campaign",
    description:
      "The job's Campaign tab in IDemFlow, built from Settings → Notifications & Communication → Content → IDemFlow URL",
  },
  // ── App Credential Expiry Notifications ────────────────────
  credentialCount: { sample: "2", description: "Number of client secrets and certificates the mail lists" },
  credentialListBlock: {
    sample: "<p>(the credentials, as a table — the preview builds it like the mail)</p>",
    description:
      "The client secrets and certificates of the mail, pre-rendered as a table: per credential its app registration with the appId, Secret or Certificate with its description, the expiry (UTC; in the reminder mail also the days left), a link to the app's Certificates & secrets page and, in the mail to the fallback recipients, the app's owners and why they cannot be reached. Below the table, in an app's mail, the owners who could not be mailed and why",
  },
  // ── Per-template document link ─────────────────────────────
  documentUrl: {
    sample: "https://contoso.sharepoint.com/sites/it/admin-onboarding",
    description:
      "The document this mail points at — set per template in the editor's 'Document link' field (setup guide, guest policy, usage policy, ...). Left empty, the link is dropped from the rendered mail instead of shipping a dead button.",
  },
  faqUrl: {
    sample: "https://contoso.sharepoint.com/sites/it/admin-onboarding#faq",
    description:
      "Self-service help for this mail — set per template in the editor's 'FAQ link' field. When set, the mail carries a 'Something not working?' block with a button below the steps; left empty, that block is dropped entirely. Point it at the FAQ anchor of the guide so the recipient lands on the answers, not on page one.",
  },
};

/**
 * Preview-only sample values for the envelope/layout tokens that are NOT
 * content variables. In production the send path supplies the real
 * values; the Settings preview and test-send need a sample.
 */
const LAYOUT_SAMPLE_VARS = {
  notificationDate: "2026-05-18",
  senderMailbox: "noreply@yourdomain.com",
  // teamName falls back to the shipped default when no admin setting is
  // present — same shape as the production render path resolves it.
  teamName: DEFAULT_TEAM_NAME,
};

/** Recursively collect {{token}} names from any string / array / object. */
function collectTokens(value, out) {
  if (typeof value === "string") {
    for (const m of value.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) out.add(m[1]);
  } else if (Array.isArray(value)) {
    for (const item of value) collectTokens(item, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectTokens(v, out);
  }
}

/**
 * Derive a template's variable list from the {{tokens}} actually used in
 * its subject + content, resolved against VARIABLE_REGISTRY. Replaces the
 * hand-maintained per-template `variables` arrays — the palette is now
 * correct by construction and cannot drift from the real content.
 */
function deriveVariables(template) {
  const tokens = new Set();
  collectTokens(template.subject, tokens);
  collectTokens(template.content, tokens);
  return [...tokens].sort().map((key) => {
    const meta = VARIABLE_REGISTRY[key];
    return meta
      ? { key, sample: meta.sample, description: meta.description }
      : { key, sample: "", description: "(unknown variable — add it to VARIABLE_REGISTRY)" };
  });
}

/** Built-in template defaults — used on first load or reset */
const DEFAULT_TEMPLATES = {
  "app-created": {
    key: "app-created",
    name: "App Registration Created",
    category: "App Registrations",
    description:
      "Sent to the assigned owners right after an App Registration is created through IDemFlow, so every owner knows what they are now responsible for.",
    subject: "New App Registration: {{appName}}",
    content: STANDARD_CONTENT["app-created"],
    body: renderStandardLayout(STANDARD_CONTENT["app-created"]),
  },
  "inactive-apps-disabled": {
    key: "inactive-apps-disabled",
    name: "Inactive App — Disabled Notifications",
    category: "App Registrations",
    description:
      "Sent to app registration owners after their app has been disabled (but not yet deleted) as part of the App Registration Lifecycle Management process. Pairs with 'Inactive App — Deleted Notifications' for the eventual purge.",
    subject: '[Notice] Your app registration "{{appName}}" has been disabled',
    content: STANDARD_CONTENT["inactive-apps-disabled"],
    body: renderStandardLayout(STANDARD_CONTENT["inactive-apps-disabled"]),
  },
  "inactive-apps-deleted": {
    key: "inactive-apps-deleted",
    name: "Inactive App — Deleted Notifications",
    category: "App Registrations",
    description:
      "Sent to app registration owners after their app has been deleted (not just disabled). Used by the manual 'Delete & send notification' row action and by any future automation delete step. The deletion is reversible for the soft-delete grace period shown in the template.",
    subject: '[Notice] Your app registration "{{appName}}" has been deleted',
    content: STANDARD_CONTENT["inactive-apps-deleted"],
    body: renderStandardLayout(STANDARD_CONTENT["inactive-apps-deleted"]),
  },
  "guest-deactivated": {
    key: "guest-deactivated",
    name: "Guest Deactivated",
    category: "Guest Accounts",
    description:
      "Sent to the guest's sponsor (manager) when a guest account is disabled due to inactivity. Informs the sponsor about the grace period before permanent deletion.",
    subject: '[Notice] Guest account "{{guestName}}" has been disabled due to inactivity',
    content: STANDARD_CONTENT["guest-deactivated"],
    body: renderStandardLayout(STANDARD_CONTENT["guest-deactivated"]),
  },
  "guest-pending-removed": {
    key: "guest-pending-removed",
    name: "Guest Pending Invitation Removed",
    category: "Guest Accounts",
    description:
      "Sent to the guest's sponsor when a guest account with a never-accepted invitation is permanently deleted by the 'Pending Guest Cleanup' automation. Mirrors the look of the App Registration deletion notification so all lifecycle mails stay visually consistent.",
    subject: '[Notice] Guest account "{{guestName}}" has been removed — invitation not accepted',
    content: STANDARD_CONTENT["guest-pending-removed"],
    body: renderStandardLayout(STANDARD_CONTENT["guest-pending-removed"]),
  },
  "device-disabled": {
    key: "device-disabled",
    name: "Device — Disabled Notifications",
    category: "Devices",
    description:
      "Sent to registered device owners when a device has been disabled. The device can no longer authenticate to organizational resources but can be re-enabled within the grace period.",
    subject: '[Notice] Your device "{{deviceName}}" has been disabled',
    content: STANDARD_CONTENT["device-disabled"],
    body: renderStandardLayout(STANDARD_CONTENT["device-disabled"]),
  },
  "device-deleted": {
    key: "device-deleted",
    name: "Device — Deleted Notifications",
    category: "Devices",
    description:
      "Sent to registered device owners when a device has been deleted. The device can no longer authenticate and is no longer visible in the tenant; it stays restorable from the recycle bin for the soft-delete grace period shown in the template.",
    subject: '[Notice] Your device "{{deviceName}}" has been deleted',
    content: STANDARD_CONTENT["device-deleted"],
    body: renderStandardLayout(STANDARD_CONTENT["device-deleted"]),
  },
  "group-deleted": {
    key: "group-deleted",
    name: "Group — Deleted Notifications",
    category: "Groups",
    description:
      "Sent to a group's owners when an admin deletes it from the Groups page. There is no 'disabled' counterpart — a group has no enabled state. The group stays restorable from the recycle bin for the soft-delete grace period shown in the template; after that its memberships and role assignments are lost permanently.",
    subject: '[Notice] The group "{{groupName}}" has been deleted',
    content: STANDARD_CONTENT["group-deleted"],
    body: renderStandardLayout(STANDARD_CONTENT["group-deleted"]),
  },
  "enterprise-app-deleted": {
    key: "enterprise-app-deleted",
    name: "Enterprise App — Deleted",
    category: "Enterprise Apps",
    description:
      "Sent to an enterprise app's owners when an admin deletes its service principal with the 'Delete & notify owners' row action on the Enterprise Apps page. The enterprise app stays restorable for the soft-delete grace period shown in the template.",
    subject: '[Notice] The enterprise app "{{appName}}" has been deleted',
    content: STANDARD_CONTENT["enterprise-app-deleted"],
    body: renderStandardLayout(STANDARD_CONTENT["enterprise-app-deleted"]),
  },
  "user-disabled": {
    key: "user-disabled",
    name: "User — Disabled Notifications",
    category: "Users",
    description:
      "Sent to a user's manager and/or sponsor after their account has been disabled (but not yet deleted) via the manual 'Disable & send notification' row action on the Users page.",
    subject: '[Notice] The account "{{userName}}" has been disabled',
    content: STANDARD_CONTENT["user-disabled"],
    body: renderStandardLayout(STANDARD_CONTENT["user-disabled"]),
  },
  "user-deleted": {
    key: "user-deleted",
    name: "User — Deleted Notifications",
    category: "Users",
    description:
      "Sent to a user's manager and/or sponsor after their account has been deleted via the manual 'Delete & send notification' row action on the Users page. The deletion is reversible for the soft-delete grace period shown in the template.",
    subject: '[Notice] The account "{{userName}}" has been deleted',
    content: STANDARD_CONTENT["user-deleted"],
    body: renderStandardLayout(STANDARD_CONTENT["user-deleted"]),
  },
  "admin-onboarding-tap": {
    key: "admin-onboarding-tap",
    name: "Admin Account — Onboarding (Temporary Access Pass)",
    category: "Privileged Access",
    description:
      "Sent to the owning Office user when a new admin account is created for them via 'Create Admin Account' on the Users page. Carries the account's sign-in name and a Temporary Access Pass for self-service onboarding: registering the two required device-bound passkeys (Microsoft Authenticator on the phone + Windows Hello on the PC). The group the account joins scopes it into the tenant's admin Conditional Access policies.",
    subject: "[Action required] Set up your new admin account {{adminUpn}}",
    content: STANDARD_CONTENT["admin-onboarding-tap"],
    body: renderStandardLayout(STANDARD_CONTENT["admin-onboarding-tap"]),
  },
  "baseline-drift-changed": {
    key: "baseline-drift-changed",
    name: "Baseline Drift Report",
    category: "Baselines",
    description:
      "Sent by the 'Baseline drift report' automation to its fixed recipients when the tenant's drift picture changed since the automation's previous run: new or resolved drift, a check that failed or recovered, or a switched posture. A summary only — no setting values, no policy names — that names since when each check drifts. Its button opens the Drift Overview and comes from Settings → Notifications & Communication → Content → IDemFlow URL; without it the mail has no button.",
    subject: "[Baseline drift] {{driftHeadline}}",
    content: STANDARD_CONTENT["baseline-drift-changed"],
    body: renderStandardLayout(STANDARD_CONTENT["baseline-drift-changed"]),
  },
  "permission-watch": {
    key: "permission-watch",
    name: "Permission Watch",
    category: "Privileged Access",
    description:
      "Sent by each 'Permission Watch' automation to its fixed recipients when a watched API permission or Entra role has a new holder — naming the holder, the right, the path and, where the audit log shows it, who granted it. Also sent once when a watch runs for the first time (a count of the current holders, never the list), when it starts failing, and when it works again. Title, badge, summary, details and subject are set per event by IDemFlow; its buttons and links into IDemFlow come from Settings → Notifications → Content → IDemFlow URL, and without it the mail has none.",
    subject: "[Permission Watch] {{watchHeadline}}",
    content: STANDARD_CONTENT["permission-watch"],
    body: renderStandardLayout(STANDARD_CONTENT["permission-watch"]),
  },
  "tenant-documentation-status": {
    key: "tenant-documentation-status",
    name: "Tenant Documentation",
    category: "Baselines",
    description:
      "Sent by the 'Tenant Documentation' job to its recipients once when a run fails and once when a run succeeds again — never for a documentation change, which the repository's commits record. It carries no detail: the cause is in the job's run history. Title and summary are filled by IDemFlow per event. Set the Document link to your IDemFlow instance so the button opens it; left empty, the button is dropped.",
    subject: "[Tenant documentation] {{docsStatusTitle}}",
    content: STANDARD_CONTENT["tenant-documentation-status"],
    body: renderStandardLayout(STANDARD_CONTENT["tenant-documentation-status"]),
  },
  "hard-deletion-protection": {
    key: "hard-deletion-protection",
    name: "Hard Deletion Protection",
    category: "Privileged Access",
    description:
      "Sent by the 'Hard Deletion Protection for T0/T1 Objects' job to its fixed recipients only when a Live run protected at least one object or failed. Counts per object type only — no object names, which stay in the job's run history. Its button opens that history and comes from Settings → Notifications & Communication → Content → IDemFlow URL; without it the mail has no button.",
    subject: "[Hard Deletion Protection] {{hdpHeadline}}",
    content: STANDARD_CONTENT["hard-deletion-protection"],
    body: renderStandardLayout(STANDARD_CONTENT["hard-deletion-protection"]),
  },
  "app-attestation-start": {
    key: "app-attestation-start",
    name: "App Owner Attestation — Campaign Start",
    category: "App Registrations",
    description:
      "Sent by the 'App Owner Attestation' job to every owner who can be reached by mail when a campaign starts: one mail per owner, listing all the app registrations they own, with one button to the IDemFlow page where they answer which are still needed. The button comes from Settings → Notifications & Communication → Content → IDemFlow URL; a Live run refuses to start a campaign without it.",
    subject: "Please confirm your app registrations by {{deadlineDate}}",
    content: STANDARD_CONTENT["app-attestation-start"],
    body: renderStandardLayout(STANDARD_CONTENT["app-attestation-start"]),
  },
  "app-attestation-reminder": {
    key: "app-attestation-reminder",
    name: "App Owner Attestation — Reminder",
    category: "App Registrations",
    description:
      "Sent by the 'App Owner Attestation' job on each of its reminder days to every owner who can be reached by mail and still has app registrations nobody has answered for: one mail per owner, listing only those apps, with one button to the IDemFlow page where they answer. Owners are re-read first, so an owner added during the campaign is reminded too. The button comes from Settings → Notifications & Communication → Content → IDemFlow URL.",
    subject: "Reminder: please confirm your app registrations by {{deadlineDate}}",
    content: STANDARD_CONTENT["app-attestation-reminder"],
    body: renderStandardLayout(STANDARD_CONTENT["app-attestation-reminder"]),
  },
  "app-attestation-unreachable": {
    key: "app-attestation-unreachable",
    name: "App Owner Attestation — Apps Without a Reachable Owner",
    category: "App Registrations",
    description:
      "Sent by the 'App Owner Attestation' job to its identity-team recipients when a campaign starts and some app registrations have no owner who can be reached by mail: the app has no owners at all, or every owner is a service principal, a disabled account or an account without a mail address. Lists each app with the owners it does have; these apps are never deactivated automatically. The button opens the job's Campaign tab via Settings → Notifications & Communication → Content → IDemFlow URL.",
    subject: "App registrations without a reachable owner: {{unreachableCount}}",
    content: STANDARD_CONTENT["app-attestation-unreachable"],
    body: renderStandardLayout(STANDARD_CONTENT["app-attestation-unreachable"]),
  },
  "app-attestation-final": {
    key: "app-attestation-final",
    name: "App Owner Attestation — Final Notice",
    category: "App Registrations",
    description:
      "Sent by the 'App Owner Attestation' job on the deadline day (after a pause: on its first run after the deadline) to every owner who can be reached by mail and still has app registrations nobody has answered for: one mail per owner, listing only those apps, saying when unconfirmed apps are deactivated — or, with deactivation off, that they are reported to the identity team. Owners are re-read first. The button comes from Settings → Notifications & Communication → Content → IDemFlow URL.",
    subject: "Last call: please confirm your app registrations today",
    content: STANDARD_CONTENT["app-attestation-final"],
    body: renderStandardLayout(STANDARD_CONTENT["app-attestation-final"]),
  },
  "app-attestation-deactivated": {
    key: "app-attestation-deactivated",
    name: "App Owner Attestation — Deactivated",
    category: "App Registrations",
    description:
      "Sent by the 'App Owner Attestation' job to every owner who can be reached by mail when it deactivated app registrations nobody confirmed (the day after the final notice at the earliest): one mail per owner, listing what was deactivated, that nothing was deleted, and how to reactivate an app that is still needed — 'Still needed' on the IDemFlow page, or Microsoft Entra. The button comes from Settings → Notifications & Communication → Content → IDemFlow URL.",
    subject: "Deactivated: {{appCount}} of your app registrations",
    content: STANDARD_CONTENT["app-attestation-deactivated"],
    body: renderStandardLayout(STANDARD_CONTENT["app-attestation-deactivated"]),
  },
  "app-attestation-deadline": {
    key: "app-attestation-deadline",
    name: "App Owner Attestation — Deadline Report",
    category: "App Registrations",
    description:
      "Sent once per campaign by the 'App Owner Attestation' job to its identity-team recipients from the day after the answer deadline (after a pause, not before the day after the last call), after that run's deactivations — also when deactivation is off: how many apps were kept, deactivated by their owner, deactivated for no answer or are still open, and the deactivated and still-open apps with their owners. The button opens the job's Campaign tab via Settings → Notifications & Communication → Content → IDemFlow URL.",
    subject: "App Owner Attestation results: answers were due {{deadlineDate}}",
    content: STANDARD_CONTENT["app-attestation-deadline"],
    body: renderStandardLayout(STANDARD_CONTENT["app-attestation-deadline"]),
  },
  "app-credentials-expiring": {
    key: "app-credentials-expiring",
    name: "App Credential Expiry — Expire Soon",
    category: "App Registrations",
    description:
      "Sent by the 'App Credential Expiry Notifications' job when client secrets or certificates of app registrations reach one of the job's reminder days (by default 30, 14, 7 and 1 day before they expire): one mail per app, to all its owners who can be reached by mail together, listing the app's credentials and naming the owners who could not be mailed. Apps without an owner who can be reached by mail go to all the job's fallback recipients together in one mail with an Owners column.",
    subject: "Action required: credentials of {{appName}} expire soon",
    content: STANDARD_CONTENT["app-credentials-expiring"],
    body: renderStandardLayout(STANDARD_CONTENT["app-credentials-expiring"]),
  },
  "app-credentials-expired": {
    key: "app-credentials-expired",
    name: "App Credential Expiry — Expired",
    category: "App Registrations",
    description:
      "Sent once by the 'App Credential Expiry Notifications' job when client secrets or certificates of app registrations expired since its previous run: one mail per app, to all its owners who can be reached by mail together, listing the app's credentials and naming the owners who could not be mailed. Apps without an owner who can be reached by mail go to all the job's fallback recipients together in one mail with an Owners column.",
    subject: "Credentials of {{appName}} expired",
    content: STANDARD_CONTENT["app-credentials-expired"],
    body: renderStandardLayout(STANDARD_CONTENT["app-credentials-expired"]),
  },
};

// ── Storage ─────────────────────────────────────────────────
/**
 * What the store keeps of a template: only what the admin set. Subject and
 * content when they differ from the shipped default, and the per-tenant
 * Document and FAQ links. Everything else (name, description, body,
 * variables, and subject or content while they equal the default) comes from
 * the code on every read, so a change to a shipped template reaches every
 * instance whose admin did not edit that part.
 */
function adminFields(key, tpl) {
  const def = DEFAULT_TEMPLATES[key];
  const own = {};
  if (typeof tpl.subject === "string" && tpl.subject !== def.subject) own.subject = tpl.subject;
  if (tpl.content && typeof tpl.content === "object" && JSON.stringify(tpl.content) !== JSON.stringify(def.content))
    own.content = tpl.content;
  if (tpl.documentUrl) own.documentUrl = tpl.documentUrl;
  if (tpl.faqUrl) own.faqUrl = tpl.faqUrl;
  if (Object.keys(own).length > 0 && tpl.updatedAt) own.updatedAt = tpl.updatedAt;
  return own;
}

/**
 * Re-apply derived, non-editable metadata to every template:
 *  - `category` — the lifecycle domain the template belongs to (e.g.
 *    "App Registrations"). Taken from the shipped default. Drives the
 *    grouped Settings template list.
 *  - `isCustomized` — whether the admin has edited the template away from
 *    its shipped default (subject or content differs). Drives the
 *    "changed" indicator next to each template in the list.
 *
 * Both are presentation metadata, never user-editable, so they are
 * computed on every read rather than trusted from the stored file.
 * Mutates `templates` in place.
 */
function applyTemplateMetadata(templates) {
  for (const [key, tpl] of Object.entries(templates)) {
    if (!tpl || typeof tpl !== "object") continue;
    const def = DEFAULT_TEMPLATES[key];
    if (!def) continue;
    tpl.category = def.category;
    tpl.isCustomized =
      tpl.subject !== def.subject ||
      JSON.stringify(tpl.content) !== JSON.stringify(def.content);
  }
}

/**
 * Every built-in template: the shipped default with the admin's own fields
 * from the store laid over it, per field (see `adminFields`). The HTML body
 * and the variable list are derived from the content on every read, never
 * stored. Reading never writes.
 */
function readTemplates() {
  const stored = readJsonOr(TEMPLATES_PATH, {});
  const merged = {};
  for (const [key, def] of Object.entries(DEFAULT_TEMPLATES)) {
    const entry = stored && typeof stored === "object" ? stored[key] : null;
    const tpl = { ...def, ...(entry && typeof entry === "object" ? adminFields(key, entry) : {}) };
    try {
      tpl.body = renderStandardLayout(tpl.content);
      tpl.variables = deriveVariables(tpl);
      merged[key] = tpl;
    } catch {
      // A stored content object the renderer cannot render (a hand edit; the
      // API renders before it saves): this template alone takes its default.
      merged[key] = { ...def, variables: deriveVariables(def) };
    }
  }
  applyTemplateMetadata(merged);
  return merged;
}

/** Write the admin's own fields of every template to disk; untouched templates are left out. */
function writeTemplates(templates) {
  const clean = {};
  for (const [key, tpl] of Object.entries(templates)) {
    if (!DEFAULT_TEMPLATES[key] || !tpl || typeof tpl !== "object") continue;
    const own = adminFields(key, tpl);
    if (Object.keys(own).length > 0) clean[key] = own;
  }
  writeJsonAtomic(TEMPLATES_PATH, clean);
}

/** Get a single template by key, or undefined if missing. */
function getNotificationTemplate(key) {
  const all = readTemplates();
  return all[key];
}

/** Update a single template — partial merge with existing + updatedAt timestamp */
function updateNotificationTemplate(key, updates) {
  const all = readTemplates();
  const existing = all[key] ?? DEFAULT_TEMPLATES[key];
  if (!existing) throw new Error(`Unknown notification template: ${key}`);

  const merged = {
    ...existing,
    ...updates,
    key: existing.key,
    // Preserve built-in metadata (name, description) from defaults.
    name: existing.name,
    description: existing.description,
    updatedAt: new Date().toISOString(),
  };
  // Variables are derived from the (possibly just-updated) content.
  merged.variables = deriveVariables(merged);
  all[key] = merged;
  writeTemplates(all);
  // Refresh derived metadata so the returned copy reflects the new edit
  // (e.g. isCustomized flips on/off) without waiting for a refetch.
  applyTemplateMetadata({ [key]: merged });
  return merged;
}

/**
 * Reset a template to its shipped default.
 *
 * `documentUrl` and `faqUrl` survive: they are per-tenant configuration the
 * admin pasted in (a SharePoint guide, a policy page, the FAQ anchor), not
 * template copy we ship. Wiping them on a content reset would silently strip
 * the links out of every following mail — the failure would only surface
 * when a recipient clicks nothing.
 */
function resetNotificationTemplate(key) {
  if (!DEFAULT_TEMPLATES[key]) throw new Error(`Unknown notification template: ${key}`);
  const all = readTemplates();
  const fresh = {
    ...DEFAULT_TEMPLATES[key],
    documentUrl: all[key]?.documentUrl || "",
    faqUrl: all[key]?.faqUrl || "",
  };
  fresh.variables = deriveVariables(fresh);
  all[key] = fresh;
  writeTemplates(all);
  // A reset template equals its default — refresh metadata so isCustomized
  // clears in the returned copy.
  applyTemplateMetadata({ [key]: fresh });
  return fresh;
}

// ── Variable substitution ───────────────────────────────────

/**
 * Replace {{variableName}} placeholders in a string with values from `vars`.
 * Unknown variables are left unchanged so admins notice they made a typo.
 */
function renderTemplate(template, vars) {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      const v = vars[key];
      return v == null ? "" : String(v);
    }
    return match;
  });
}

/**
 * Two-layer rendering: render the inner body first with all variables,
 * then inject it into the envelope at the {{mailBody}} placeholder so
 * brand tokens resolve consistently in both layers. A variable in parentheses
 * that renders empty (a time-ago value without a date) takes its " ()" with it;
 * every other text stays as written. Template bodies are
 * always fragments — readTemplates renders them from the content model
 * on every read.
 */
function renderNotificationTemplate(template, envelope, vars) {
  if (!template) return "";
  const withoutEmpty = template.replace(/ \(\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\)/g, (match, key) => (vars[key] === "" ? "" : match));
  const renderedInner = dropEmptyLinks(renderTemplate(withoutEmpty, vars));
  return renderTemplate(envelope, { ...vars, mailBody: renderedInner });
}

// Microsoft's own "My Sign-Ins" web app (mysignins.microsoft.com). Both
// values are fixed first-party constants, identical in every tenant — they
// are not admin-configurable and must not become settings.
const MY_SIGNINS_CLIENT_ID = "19db86c3-b2b9-44cc-b339-36da233a3be2";
const MY_SIGNINS_REDIRECT_URI = "https://mysignins.microsoft.com";

/**
 * Build the one-click "Admin Setup" link for a new admin account.
 *
 * It sends the recipient straight into the My Sign-Ins security-info flow
 * with their admin UPN pre-filled, so they neither type the account name
 * nor navigate there themselves. Two query parameters carry the work:
 *   - `login_hint`   → the admin UPN, so the sign-in page starts on the
 *                      right account instead of the browser's current one
 *   - `prompt=select_account` → forces the account chooser, which is what
 *                      stops a signed-in regular account being used silently
 *
 * URLSearchParams does the percent-encoding, so the `@` in the UPN becomes
 * `%40` and the redirect URI is escaped — a hand-built string gets this
 * wrong and Entra rejects the request.
 *
 * Returns an empty string without a UPN, so the button is dropped rather
 * than pointing at a broken sign-in.
 */
function buildAdminSetupUrl(adminUpn) {
  if (!adminUpn || typeof adminUpn !== "string") return "";
  const params = new URLSearchParams({
    client_id: MY_SIGNINS_CLIENT_ID,
    redirect_uri: MY_SIGNINS_REDIRECT_URI,
    scope: "openid profile",
    prompt: "select_account",
    login_hint: adminUpn.trim(),
  });
  return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params}`;
}

/**
 * Format a Temporary Access Pass lifetime as readable text.
 *
 * Entra allows up to 30 days, which as a raw hour count ("expires after 720
 * hours") is something no recipient converts in their head. Anything beyond
 * two days is therefore expressed in days; shorter passes stay in hours,
 * which is how admins configure them.
 *
 * Returns an empty string for a missing or non-numeric input so a broken
 * value never renders as "NaN hours" in a mail.
 */
function formatTapValidity(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0) return "";
  if (h <= 48) return `${h} ${h === 1 ? "hour" : "hours"}`;
  const days = Math.round(h / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * Remove links whose URL resolved to nothing.
 *
 * A template's call-to-action carries the URL as a placeholder (e.g.
 * `href="{{documentUrl}}"`), so renderStandardLayout cannot tell at layout
 * time whether a link will exist — it always emits the button. When the
 * template has no document link the substitution leaves `href=""`, which
 * would ship a button that goes nowhere. This runs after substitution,
 * where the answer is known, and drops the dead link instead.
 *
 * Dead links are removed one by one, so a button row holding a primary and
 * a secondary button loses only the button that has no target — the other
 * survives. The centered wrapper is dropped only once nothing is left in
 * it, otherwise its 24px margins would leave a gap in the mail. Inline
 * links (the context section's "Learn more ›" suffix) are covered by the
 * same per-anchor pass.
 *
 * The help strip is all-or-nothing: without its FAQ button the remaining
 * "Something not working?" text points nowhere, so a leftover grey box
 * would be worse than no box. It is therefore removed as a whole — but
 * only AFTER the per-anchor pass, and by inspecting the cleaned-up strip
 * rather than matching href="" inside it. A regex spanning from the strip
 * to an empty href would, when the FAQ link IS set, run past the strip
 * into a later dead link and delete everything in between.
 *
 * Exported for unit testing.
 */
function dropEmptyLinks(html) {
  if (!html || !html.includes('href=""')) return html;
  return html
    .replace(/\s*<a href=""[\s\S]*?<\/a>/g, "")
    .replace(/<div style="text-align:center;margin:24px 0;">\s*<\/div>/g, "")
    .replace(/<div data-slot="help"[\s\S]*?<\/div>/g, (strip) =>
      strip.includes("<a ") ? strip : "",
    );
}

// ── Contact block pre-rendering ─────────────────────────────

/**
 * Escape a string for safe inclusion in HTML attribute values and text.
 * Used when rendering admin-provided URLs/phone numbers into the contact
 * block so a malformed or hostile setting cannot break the email layout.
 */
function escapeHtml(str) {
  if (str == null) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Build the IT Service Contacts HTML block that is injected into the
 * inactive-apps notification footer via the `{{contactBlock}}` variable.
 *
 * Returns an empty string when none of the four channels are configured —
 * in that case the email simply falls back to the existing "reach out to
 * the IAM team" line and no orphaned heading appears. Each channel is
 * rendered conditionally so admins can configure only the ones their
 * organisation actually offers (e.g. Teams + ITSM but no phone).
 *
 * Inputs come from notification-config.json (managed via the Settings UI)
 * so the same block applies to every email regardless of which automation
 * triggered it.
 */
function buildContactBlockHtml({
  itsmIncidentUrl = "",
  itsmChangeUrl = "",
  teamsSupportUrl = "",
  serviceDeskPhone = "",
  brandPrimary = DEFAULT_BRAND_TOKENS.brandPrimary,
  brandTableBg = DEFAULT_BRAND_TOKENS.brandTableBg,
  brandBorderColor = DEFAULT_BRAND_TOKENS.brandBorderColor,
} = {}) {
  const linkColor = escapeHtml(brandPrimary);
  const tableBg = escapeHtml(brandTableBg);
  const borderColor = escapeHtml(brandBorderColor);
  const items = [];

  if (itsmIncidentUrl) {
    items.push(
      `<li style="margin-bottom:4px;"><b>ITSM Incident:</b> <a href="${escapeHtml(
        itsmIncidentUrl
      )}" style="color:${linkColor};text-decoration:none;">Open a ticket</a> &mdash; for issues that need to be fixed</li>`
    );
  }
  if (itsmChangeUrl) {
    items.push(
      `<li style="margin-bottom:4px;"><b>ITSM Change Request:</b> <a href="${escapeHtml(
        itsmChangeUrl
      )}" style="color:${linkColor};text-decoration:none;">Submit a change</a> &mdash; for planned changes</li>`
    );
  }
  if (teamsSupportUrl) {
    items.push(
      `<li style="margin-bottom:4px;"><b>Microsoft Teams:</b> <a href="${escapeHtml(
        teamsSupportUrl
      )}" style="color:${linkColor};text-decoration:none;">Support channel</a></li>`
    );
  }
  if (serviceDeskPhone) {
    const telHref = String(serviceDeskPhone).replace(/[^+0-9]/g, "");
    items.push(
      `<li style="margin-bottom:4px;"><b>Service Desk:</b> <a href="tel:${escapeHtml(
        telHref
      )}" style="color:${linkColor};text-decoration:none;">${escapeHtml(serviceDeskPhone)}</a></li>`
    );
  }

  if (items.length === 0) return "";

  return (
    `<div style="margin:8px 0 12px 0;padding:10px 14px;background-color:${tableBg};border:1px solid ${borderColor};border-radius:4px;">` +
    `<p style="margin:0 0 6px 0;font-weight:bold;color:#374151;font-size:12px;">Need help? Reach out via:</p>` +
    `<ul style="margin:0;padding-left:18px;font-size:12px;color:#444;">${items.join("")}</ul>` +
    `</div>`
  );
}

// ── Customer logo block ─────────────────────────────────────

/**
 * Build the customer-branding logo HTML for the `{{logoBlock}}`
 * template variable. The logo is positioned in the footer next to the
 * IAM team signature (right column of a 2-column table inside the
 * template body) — the signature-adjacent placement reads as
 * authoritative/corporate, while a top-of-mail logo would read as
 * marketing. Recognised pattern in ServiceNow / SAP / GitHub
 * lifecycle mails.
 *
 * Returns an empty string when no readable logo is stored (the caller
 * then passes no size) — the right cell of the footer table then renders
 * as empty whitespace; the signature on the left stays unchanged.
 *
 * Output is a bare <img> tag (no wrapping div) so the template body
 * controls layout via the surrounding `<td align="right" valign="bottom">`.
 * Right-alignment and vertical baseline come from the cell attributes
 * — both Outlook Classic and modern clients honor those reliably,
 * unlike CSS `text-align`/`margin-left:auto` on a wrapping div which
 * Outlook desktop ignores for block-level children.
 *
 * The image is the inline attachment `cid:customer-logo` that
 * sendNotificationEmail adds (ADR 0030). The width/height HTML
 * attributes (not CSS) are required because Outlook for Windows ignores
 * CSS sizing on images: the logo's natural size is fitted into the
 * TARGET_LOGO_HEIGHT_PX × MAX_LOGO_WIDTH_PX box with one scale for both
 * sides (mailLogoSize), so it is never squashed.
 */
function buildLogoHtml({ width = 0, height = 0, altText = "" } = {}) {
  const naturalW = Number(width);
  const naturalH = Number(height);
  if (!(naturalW > 0) || !(naturalH > 0)) return "";

  const { width: renderW, height: renderH } = mailLogoSize(naturalW, naturalH);
  const safeAlt = escapeHtml(altText || "Customer logo");

  // border:0 + outline:none disable the default linked-image blue
  // border some legacy Outlook versions still draw.
  // display:inline-block lets the parent td's align="right" attribute
  // push the img to the right edge — display:block would force the
  // img to its own line and ignore align. vertical-align:bottom
  // anchors it to the signature baseline in the left cell.
  return (
    `<img src="cid:customer-logo" alt="${safeAlt}" class="idf-logo" width="${renderW}" height="${renderH}" ` +
    `style="max-height:${TARGET_LOGO_HEIGHT_PX}px;max-width:${MAX_LOGO_WIDTH_PX}px;display:inline-block;border:0;outline:none;text-decoration:none;vertical-align:bottom;">`
  );
}

// ── Vendor attribution block ────────────────────────────────

/**
 * Build the raw HTML for the "Powered by IDemFlow" footer.
 *
 * Placement is deliberately tertiary (separate visual section below
 * the IAM-team signature) so it does not compete with the customer's
 * brand or the IAM team's authority — the recipient first identifies
 * the customer, then the action, then optionally the vendor. This
 * matches the Slack/Mailchimp/Asana convention.
 *
 * Text only, no image: an image is loaded by the recipient's mail
 * client from wherever it is hosted, so a vendor-hosted mark would send
 * a request to the vendor for every opened mail of every instance.
 */
function buildPoweredByHtml() {
  // Rendered as plain text on purpose (no vendor hyperlink): a
  // vendor link in every tenant mail reads as advertising.
  return (
    `<div style="margin-top:14px;padding-top:12px;font-size:10px;color:#9ca3af;text-align:center;">` +
    `Powered by <b style="color:#6b7280;">${PRODUCT_NAME}</b>` +
    `</div>`
  );
}

/**
 * Inject the "Powered by IDemFlow" footer into a fully-rendered mail
 * body. Applied AFTER `renderTemplate()` at every dispatch site so the
 * attribution appears on every mail regardless of whether the persisted
 * template body contains a placeholder — including admin-customised
 * templates that pre-date this feature.
 *
 * The block is vendor-fixed (the name is a code-level constant), so
 * making it a Mustache variable would have created two failure modes:
 * a customised template body that omits the placeholder silently drops
 * the attribution, and an admin who edits the wrong segment can remove
 * the attribution entirely. Injection at dispatch time avoids both.
 *
 * Insertion strategy: place the block immediately before `</body>` so
 * it lives inside the document body (mail-client-friendly) and lands
 * at the very bottom of the rendered card. Falls back to appending at
 * the end of the string if the body has no `</body>` tag — which
 * shouldn't happen for our templates but keeps the helper safe for
 * any future fragment-style template that omits the document chrome.
 */
function injectPoweredByFooter(renderedBody) {
  if (typeof renderedBody !== "string" || !renderedBody) {
    return renderedBody;
  }
  const footer = buildPoweredByHtml();
  const closingBody = renderedBody.lastIndexOf("</body>");
  if (closingBody === -1) {
    return renderedBody + footer;
  }
  return (
    renderedBody.slice(0, closingBody) + footer + renderedBody.slice(closingBody)
  );
}

module.exports = {
  DEFAULT_ENVELOPE_BODY,
  // The shipped wording, so a mail can tell an admin's edit from it (automation-engine.cjs).
  DEFAULT_TEMPLATES,
  // Preview-only sample values for the envelope tokens (not content vars).
  LAYOUT_SAMPLE_VARS,
  // Central layout renderer — re-exported so server.cjs can render a
  // `content` object without importing notification-layout.cjs directly.
  renderStandardLayout,
  readTemplates,
  getNotificationTemplate,
  updateNotificationTemplate,
  resetNotificationTemplate,
  renderTemplate,
  renderNotificationTemplate,
  // Post-substitution cleanup — exported for unit tests.
  dropEmptyLinks,
  // {{tapValidFor}} formatter — exported for unit tests.
  formatTapValidity,
  // {{adminSetupUrl}} builder — exported for unit tests.
  buildAdminSetupUrl,
  buildContactBlockHtml,
  buildLogoHtml,
  buildBrandVariables,
  injectPoweredByFooter,
  // Shared HTML escaper — also used by automation-engine's preview banner.
  escapeHtml,
  // Email-signature helpers — dispatch sites resolve config.teamName
  // through this so render of {{teamName}} is consistent across server,
  // automation engine, preview and test-send paths.
  DEFAULT_TEAM_NAME,
  resolveTeamName,
};
