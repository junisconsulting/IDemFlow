/**
 * notification-layout.cjs — the ONE standardized notification layout.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * Why this file exists
 * ─────────────────────────────────────────────────────────────────────────
 * Previously every notification template was a hand-authored HTML body.
 * Adding a template meant writing a full HTML document; a cross-cutting
 * change (contact block, header redesign) meant editing N templates plus a
 * migration. With 30+ templates that does not scale.
 *
 * The fix: separate STRUCTURE from CONTENT.
 *   - The structure (this layout) is written ONCE, here.
 *   - Each template is just a small typed `content` object — no HTML.
 *
 * A new template = ~8 fields. A cross-cutting visual change = edit this
 * file once, zero migrations, no drift possible.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * The canonical structure (inverted pyramid — most important first)
 * ─────────────────────────────────────────────────────────────────────────
 *   1. Header   — status badge + brand-coloured title + category subtitle
 *   2. Greeting — "Hello {name},"
 *   3. Summary  — 1–2 sentences: what happened, to which object, why
 *   4. Facts    — a scannable table identifying the object + key data
 *   5. KeyMsg   — OPTIONAL coloured callout: the one unmissable thing
 *                 (deadline / grace period / consequence)
 *   6. Action   — the single "what you need to do" block (+ optional 1 CTA)
 *   6b. Steps   — OPTIONAL compressed numbered walkthrough below the action
 *                 block, for recipients who act straight from the mail
 *   6c. Help    — "something not working?" strip with the FAQ button,
 *                 shown when the template carries a FAQ link
 *   7. Context  — OPTIONAL one-line "why this happens" (+ optional link)
 *   8. Contact  — the IT Service contact block (always, automatic)
 * The greeting, help strip, contact block and footer are 100% automatic —
 * never per-template. Criticality colours live in the badge and the KeyMsg
 * callout; the title is always the brand colour.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * The content schema (what a template supplies)
 * ─────────────────────────────────────────────────────────────────────────
 *   {
 *     badge:    { severity: "warning"|"critical"|"danger"|"info"|"neutral", label },
 *     title:    string,
 *     category: string,                       // header subtitle
 *     greeting: string,                       // e.g. "Hello {{ownerName}},"
 *     summary:  string,                       // 1–2 sentence lede (HTML ok)
 *     facts:    [ { label, value } ],
 *     detailsHtml: string | null,              // raw block after the facts (code-built mails only)
 *     keyMessage: { severity, title, text } | null,
 *     action:   { heading, body,                // no heading and body: no box, buttons only
 *                 cta:          { label, href } | null,   // primary, filled
 *                 ctaSecondary: { label, href } | null }, // outlined, right of it
 *     steps:    { heading, items: [string] } | null,    // compressed numbered guide
 *     context:  { text, learnMoreUrl, label? } | null,  // label defaults to "Why this happens"
 *   }
 *
 * The renderer emits an inner-body HTML fragment with {{variable}}
 * placeholders intact — they are resolved later by renderTemplate() and
 * wrapped in the envelope. The `{{contactBlock}}` placeholder is appended
 * automatically and resolved by the existing contact-block machinery.
 */

/**
 * Solid status-badge background colours. White badge text must clear WCAG
 * AA (≥4.5:1 for small bold text) — the warning shade is therefore a deep
 * amber, not the lighter callout amber.
 */
const BADGE_COLORS = {
  warning: "#b45309",
  critical: "#b91c1c",
  danger: "#dc2626",
  info: "#4f46e5",
  // Set by code only (the Permission Watch "working again" mail) — the
  // template editor offers the four above.
  neutral: "#4b5563",
};

/** Callout background / border per severity (light tint + stronger border). */
const CALLOUT_BG = {
  warning: "#fff8e7",
  critical: "#fee2e2",
  danger: "#fee2e2",
  info: "#e0e7ff",
};
const CALLOUT_BORDER = {
  warning: "#f59e0b",
  critical: "#dc2626",
  danger: "#dc2626",
  info: "#818cf8",
};

/**
 * Render a `content` object into the standardized inner-body HTML fragment.
 * Output keeps {{variable}} placeholders — they resolve downstream.
 */
function renderStandardLayout(content) {
  const c = content || {};
  const parts = [];

  // ── 1. Header — status badge + brand title + category subtitle ──────
  const badge =
    c.badge && c.badge.label
      ? `\n  <span style="display:inline-block;background-color:${
          BADGE_COLORS[c.badge.severity] || BADGE_COLORS.info
        };color:#ffffff;font-size:11px;font-weight:bold;letter-spacing:0.6px;` +
        `text-transform:uppercase;padding:3px 9px;border-radius:3px;` +
        `margin:0 0 10px 0;">${c.badge.label}</span>`
      : "";
  parts.push(
    `<!-- Header -->\n` +
      `<div style="border-left:4px solid {{brandPrimary}};padding-left:14px;margin-bottom:22px;">${badge}\n` +
      `  <h2 style="font-family:{{brandHeadingFont}};color:{{brandPrimary}};font-size:22px;margin:0 0 6px 0;">${
        c.title || ""
      }</h2>` +
      (c.category
        ? `\n  <p style="margin:0;color:#666;font-size:13px;">${c.category}</p>`
        : "") +
      `\n</div>`,
  );

  // ── 2. Greeting + 3. Summary (the lede) ─────────────────────────────
  if (c.greeting) parts.push(`<p>${c.greeting}</p>`);
  if (c.summary) parts.push(`<p>${c.summary}</p>`);

  // ── 4. Facts table ──────────────────────────────────────────────────
  // Responsiveness, two layers:
  //  - Baseline (every client, no media query): `table-layout:fixed` keeps
  //    the table at `width:100%` instead of expanding to fit content, the
  //    label column is a *percentage* (not a fixed 180px that would eat a
  //    whole phone screen), and `word-break`/`overflow-wrap` let long
  //    tokens (a guest email, a GUID) wrap instead of overflowing.
  //  - Phones (envelope @media, see notification-templates.cjs): the
  //    `idf-facts` / `idf-fact-label` / `idf-fact-value` classes let the
  //    media query stack the label above its value, so neither column is
  //    crushed into a one-letter-per-line sliver on a ~300px screen.
  if (Array.isArray(c.facts) && c.facts.length > 0) {
    const rows = c.facts
      .map(
        (f, i) =>
          `  <tr>\n` +
          `    <td class="idf-fact-label" style="padding:10px 14px;${
            i < c.facts.length - 1
              ? "border-bottom:1px solid {{brandBorderColor}};"
              : ""
          }width:34%;color:#666;word-break:break-word;overflow-wrap:break-word;">${f.label}</td>\n` +
          `    <td class="idf-fact-value" style="padding:10px 14px;${
            i < c.facts.length - 1
              ? "border-bottom:1px solid {{brandBorderColor}};"
              : ""
          }word-break:break-word;overflow-wrap:break-word;">${f.value}</td>\n` +
          `  </tr>`,
      )
      .join("\n");
    parts.push(
      `<table class="idf-facts" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;border-collapse:collapse;` +
        `background-color:{{brandTableBg}};border:1px solid {{brandBorderColor}};` +
        `border-radius:4px;margin:18px 0;">\n${rows}\n</table>`,
    );
  }

  // ── 4b. Details block (optional) — code-built block markup, e.g. the Permission Watch's holder cards.
  if (c.detailsHtml) parts.push(`<div style="margin:18px 0;">${c.detailsHtml}</div>`);

  // ── 5. Key message callout (optional) ───────────────────────────────
  if (c.keyMessage && c.keyMessage.text) {
    const sev = c.keyMessage.severity || "warning";
    parts.push(
      `<div style="background-color:${
        CALLOUT_BG[sev] || CALLOUT_BG.warning
      };border-left:4px solid ${
        CALLOUT_BORDER[sev] || CALLOUT_BORDER.warning
      };padding:14px 18px;margin:20px 0;border-radius:0 4px 4px 0;">\n` +
        (c.keyMessage.title
          ? `  <p style="margin:0 0 6px 0;font-weight:bold;">${c.keyMessage.title}</p>\n`
          : "") +
        `  <p style="margin:0;font-size:13px;">${c.keyMessage.text}</p>\n` +
        `</div>`,
    );
  }

  // ── 6. Action — the single "what you need to do" block + optional CTA ─
  // The buttons render even without the box: a mail with nothing to do can
  // still offer a link.
  const action = c.action || {};
  if (action.body || action.heading) {
    parts.push(
      `<div style="background-color:{{brandPrimarySoftBg}};border-left:4px solid {{brandPrimary}};` +
        `padding:14px 18px;margin:20px 0;border-radius:0 4px 4px 0;">\n` +
        `  <p style="margin:0 0 8px 0;font-weight:bold;color:{{brandPrimary}};">${
          action.heading || "What you need to do"
        }</p>\n` +
        `  <p style="margin:0;font-size:13px;color:#444;">${action.body || ""}</p>\n` +
        `</div>`,
    );
  }
  // Buttons live in ONE centered row so a primary + secondary pair reads
  // as a pair. The primary is filled, the secondary outlined — the eye
  // goes to the action we want taken first. Both are optional; a button
  // whose href resolves to an empty string is removed after substitution
  // by dropEmptyLinks, and an empty row collapses with it.
  const buttons = [];
  if (action.cta && action.cta.label && action.cta.href) {
    buttons.push(
      `  <a href="${action.cta.href}" style="display:inline-block;background-color:{{brandPrimary}};` +
        `color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:4px;` +
        `font-weight:bold;font-size:13px;margin:4px 6px;">${action.cta.label}</a>`,
    );
  }
  if (action.ctaSecondary && action.ctaSecondary.label && action.ctaSecondary.href) {
    // Outlined rather than filled: Outlook ignores most CSS but honours
    // border + background on an inline-block anchor, so the contrast
    // between the two buttons survives there too.
    buttons.push(
      `  <a href="${action.ctaSecondary.href}" style="display:inline-block;background-color:#ffffff;` +
        `color:{{brandPrimary}};text-decoration:none;padding:11px 23px;border-radius:4px;` +
        `border:1px solid {{brandPrimary}};font-weight:bold;font-size:13px;margin:4px 6px;">` +
        `${action.ctaSecondary.label}</a>`,
    );
  }
  if (buttons.length > 0) {
    parts.push(
      `<div style="text-align:center;margin:24px 0;">\n${buttons.join("\n")}\n</div>`,
    );
  }

  // ── 6b. Steps — optional compressed numbered walkthrough ────────────
  // For recipients who act straight from the mail instead of opening the
  // full guide. Plain numbered list, inline styles only (mail clients).
  if (c.steps && Array.isArray(c.steps.items) && c.steps.items.length > 0) {
    const items = c.steps.items
      .map((s) => `    <li style="margin:0 0 8px 0;">${s}</li>`)
      .join("\n");
    parts.push(
      `<div style="margin:20px 0;">\n` +
        (c.steps.heading
          ? `  <p style="margin:0 0 8px 0;font-weight:bold;">${c.steps.heading}</p>\n`
          : "") +
        `  <ol style="margin:0;padding-left:22px;font-size:13px;color:#444;">\n${items}\n  </ol>\n` +
        `</div>`,
    );
  }

  // ── 6c. Help — self-service strip, driven by the template's FAQ link ─
  // Placed here on purpose: a recipient does not get stuck while reading
  // the action block, they get stuck somewhere inside the steps above. A
  // help button up in the button row is read before anything has gone
  // wrong and forgotten by the time it matters.
  //
  // Not a content slot but automatic chrome, like the greeting and the
  // contact block: it always renders with the {{faqUrl}} placeholder, and
  // when the template carries no FAQ link the substitution leaves href=""
  // and dropEmptyLinks removes the whole strip. One URL field therefore
  // switches the block on for any template, with no content edit.
  //
  // Kept FLAT — one <p> and one <a>, no nested <div> — because that is
  // what lets dropEmptyLinks match the strip with a single non-greedy
  // regex. Neutral grey rather than the action block's brand tint, so the
  // two never read as equally important.
  parts.push(
    `<div data-slot="help" style="background-color:#f6f7f9;border:1px solid #e2e5e9;` +
      `border-radius:4px;padding:16px 18px;margin:24px 0;text-align:center;">\n` +
      `  <p style="margin:0 0 12px 0;font-size:13px;color:#444;text-align:left;">` +
      `<b>Something not working?</b> The FAQ answers the questions that come up most ` +
      `often — please check it before contacting the {{teamName}}.</p>\n` +
      `  <a href="{{faqUrl}}" style="display:inline-block;background-color:#ffffff;` +
      `color:{{brandPrimary}};text-decoration:none;padding:11px 23px;border-radius:4px;` +
      `border:1px solid {{brandPrimary}};font-weight:bold;font-size:13px;">Open the FAQ</a>\n` +
      `</div>`,
  );

  // ── 7. Context — one-line rationale (optional) ──────────────────────
  if (c.context && c.context.text) {
    const link = c.context.learnMoreUrl
      ? ` <a href="${c.context.learnMoreUrl}" style="color:{{brandPrimary}};text-decoration:none;">Learn more &rsaquo;</a>`
      : "";
    // The lead-in label is per-template: a lifecycle deletion notice must not
    // claim to explain passkeys. Falls back to a topic-neutral label.
    const label = c.context.label || "Why this happens";
    parts.push(
      `<p style="font-size:12px;color:#666;margin:18px 0 0 0;">` +
        `<b>${label}:</b> ${c.context.text}${link}</p>`,
    );
  }

  // ── 8. Contact block — always last, directly above the envelope footer ─
  parts.push(`{{contactBlock}}`);

  return parts.join("\n\n");
}

/**
 * The 7 built-in templates as typed content objects.
 *
 * Text follows the inverted pyramid: essential first, the rationale
 * trimmed to one line. The verbose inlined "lifecycle policy" lists and
 * the multiple escape-hatch notes of the old templates are intentionally
 * dropped — a notification is not documentation.
 */
const STANDARD_CONTENT = {
  "app-created": {
    badge: { severity: "info", label: "Notice" },
    title: "You are an owner of a new app registration",
    category: "Entra ID App Registration Governance",
    greeting: "Hello {{ownerName}},",
    summary:
      "The app registration <b>{{appName}}</b> was created and you have been assigned as an owner.",
    facts: [
      { label: "App name", value: "{{appName}}" },
      { label: "Application (client) ID", value: "{{appId}}" },
      { label: "Object ID", value: "{{objectId}}" },
      { label: "Description", value: "{{appDescription}}" },
      { label: "Tags", value: "{{tagsList}}" },
    ],
    keyMessage: {
      severity: "info",
      title: "You are responsible for this app",
      text: "As an owner you manage the credentials, permissions and lifecycle of this app registration.",
    },
    action: {
      heading: "What you need to do",
      body: "Review the application settings and configure authentication as needed.",
      cta: {
        label: "Open app registration in Microsoft Entra",
        href: "{{portalLink}}",
      },
    },
    context: {
      text: "Ownership keeps every app registration accountable — apps without responsive owners are flagged by governance checks.",
      learnMoreUrl: null,
    },
  },

  "inactive-apps-disabled": {
    badge: { severity: "warning", label: "Notice" },
    title: "Your app registration has been disabled",
    category: "Entra ID App Registration Lifecycle Management",
    greeting: "Hello {{ownerName}},",
    summary:
      "Your app registration <b>{{appName}}</b> was disabled because nobody has used it recently. You can reactivate it yourself at any time.",
    facts: [
      { label: "App name", value: "{{appName}}" },
      { label: "Application (client) ID", value: "{{appId}}" },
      { label: "Last sign-in", value: "{{lastActivityDate}} ({{daysInactive}})" },
      { label: "Current status", value: "Disabled" },
    ],
    keyMessage: {
      severity: "critical",
      title: "Permanent deletion on {{deletionDate}}",
      text: "Reactivate the app before then to keep it. No further notice follows.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still needed?</b> Open the app in the Microsoft Entra admin center and click <b>Activate</b> on the Overview page — reactivation is immediate.<br><br><b>No longer needed?</b> No action required.",
      cta: {
        label: "Open app registration in Microsoft Entra",
        href: "{{portalLink}}",
      },
    },
    context: {
      text: "Unused app registrations with live credentials expand the attack surface, so inactive ones are cleaned up automatically.",
      learnMoreUrl: null,
    },
  },

  "inactive-apps-deleted": {
    badge: { severity: "critical", label: "Notice" },
    title: "Your app registration has been deleted",
    category: "Entra ID App Registration Lifecycle Management",
    greeting: "Hello {{ownerName}},",
    summary:
      "Your app registration <b>{{appName}}</b> was deleted after prolonged inactivity. The deletion can still be reversed for a short time.",
    facts: [
      { label: "App name", value: "{{appName}}" },
      { label: "Application (client) ID", value: "{{appId}}" },
      { label: "Last sign-in", value: "{{lastActivityDate}}" },
      { label: "Current status", value: "Deleted (soft-deleted, recoverable)" },
    ],
    keyMessage: {
      severity: "critical",
      title: "Recoverable until {{deletionDate}}",
      text: "After that date the app is permanently purged and can no longer be restored.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still needed?</b> Contact the {{teamName}} now and quote the Application ID above — a restore is only possible until {{deletionDate}}.<br><br><b>No longer needed?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Unused app registrations are removed automatically to reduce the tenant's attack surface.",
      learnMoreUrl: null,
    },
  },

  "guest-deactivated": {
    badge: { severity: "warning", label: "Notice" },
    title: "Guest account disabled due to inactivity",
    category: "Entra ID Guest Lifecycle Management",
    greeting: "Hello {{sponsorName}},",
    summary:
      "The guest account <b>{{guestName}}</b>, which you sponsor, was disabled because it has not signed in recently.",
    facts: [
      { label: "Guest name", value: "{{guestName}}" },
      { label: "Guest email / UPN", value: "{{guestEmail}}" },
      { label: "Last sign-in", value: "{{lastSignInDate}} ({{daysInactive}})" },
      { label: "Current status", value: "Disabled" },
    ],
    keyMessage: {
      severity: "warning",
      title: "Permanent deletion on {{deletionDate}}",
      text: "If the account is not reactivated before then, it is deleted automatically. No further notice follows.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still needed?</b> Contact the {{teamName}} to reactivate the guest account.<br><br><b>No longer needed?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Inactive guest accounts are cleaned up automatically to keep external access current.",
      learnMoreUrl: null,
    },
  },

  "guest-pending-removed": {
    badge: { severity: "critical", label: "Notice" },
    title: "Guest removed — invitation not accepted",
    category: "Entra ID Guest Lifecycle Management",
    greeting: "Hello {{sponsorName}},",
    summary:
      "The guest invitation for <b>{{guestName}}</b>, which you sponsor, was deleted because it was never accepted within the {{pendingThresholdDays}}-day acceptance window.",
    facts: [
      { label: "Guest name", value: "{{guestName}}" },
      { label: "Guest email / UPN", value: "{{guestEmail}}" },
      { label: "Invited on", value: "{{createdDate}} ({{daysPending}} days ago)" },
      { label: "Invitation status", value: "Never accepted" },
    ],
    keyMessage: null,
    action: {
      heading: "Still need this guest?",
      body: "Re-invite them through the standard invitation process and ask them to accept within a few days. If the first invitation never arrived, ask them to check their spam folder.",
      cta: null,
    },
    context: {
      text: "Long-pending invitations indicate abandoned onboarding and leave orphaned directory objects, so they are cleaned up automatically.",
      learnMoreUrl: null,
    },
  },

  "device-disabled": {
    badge: { severity: "warning", label: "Notice" },
    title: "Your device has been disabled",
    category: "Entra ID Device Lifecycle Management",
    greeting: "Hello {{ownerName}},",
    summary:
      "Your registered device <b>{{deviceName}}</b> was disabled and can no longer authenticate to organizational resources.",
    facts: [
      { label: "Device name", value: "{{deviceName}}" },
      { label: "Device ID", value: "{{deviceId}}" },
      { label: "Operating system", value: "{{operatingSystem}}" },
      { label: "Last activity", value: "{{lastSeenDate}} ({{daysSinceLastSeen}})" },
      { label: "Current status", value: "Disabled" },
    ],
    keyMessage: {
      severity: "warning",
      title: "Permanent deletion on {{deletionDate}}",
      text: "The device is disabled for {{gracePeriodDays}} days. Have it re-enabled before then to keep it.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still using this device?</b> Contact your IT service desk with the device ID above to have it re-enabled.<br><br><b>No longer using it?</b> No action required.",
      cta: { label: "View device details", href: "{{portalLink}}" },
    },
    context: {
      text: "Devices that have not signed in for a long time are cleaned up automatically as part of device lifecycle management.",
      learnMoreUrl: null,
    },
  },

  "device-deleted": {
    badge: { severity: "danger", label: "Notice" },
    title: "Your device has been deleted",
    category: "Entra ID Device Lifecycle Management",
    greeting: "Hello {{ownerName}},",
    summary:
      "Your registered device <b>{{deviceName}}</b> was deleted and can no longer authenticate to organizational resources.",
    facts: [
      { label: "Device name", value: "{{deviceName}}" },
      { label: "Device ID", value: "{{deviceId}}" },
      { label: "Operating system", value: "{{operatingSystem}}" },
      { label: "Last activity", value: "{{lastSeenDate}} ({{daysSinceLastSeen}})" },
      { label: "Current status", value: "Deleted (soft-deleted, recoverable)" },
    ],
    keyMessage: {
      severity: "critical",
      title: "Recoverable until {{deletionDate}}",
      text: "For {{gracePeriodDays}} days the deletion can still be reversed. After {{deletionDate}} the device is permanently purged.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still using this device?</b> Contact your IT service desk immediately with the device ID above — recovery is only possible within the window.<br><br><b>No longer using it?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Devices that stay inactive are removed automatically as part of device lifecycle management.",
      learnMoreUrl: null,
    },
  },

  // ── Group lifecycle ──────────────────────────────────────────
  // Sent to a group's OWNERS when an admin deletes it from the Groups
  // page. There is no "disabled" counterpart: a group has no enabled
  // state to toggle. The owner is a responsible person rather than an
  // admin, so — like the user and guest templates — no portal CTA.
  "group-deleted": {
    badge: { severity: "danger", label: "Notice" },
    title: "A group you own has been deleted",
    category: "Entra ID Group Lifecycle Management",
    greeting: "Hello {{ownerName}},",
    summary:
      "The group <b>{{groupName}}</b>, which you own, was deleted. Everyone who was a member has lost the access it granted.",
    facts: [
      { label: "Group name", value: "{{groupName}}" },
      { label: "Group type", value: "{{groupType}}" },
      { label: "Members at deletion", value: "{{memberCount}}" },
      { label: "Description", value: "{{groupDescription}}" },
      { label: "Current status", value: "Deleted (soft-deleted, recoverable)" },
    ],
    keyMessage: {
      severity: "critical",
      title: "Recoverable until {{deletionDate}}",
      text:
        "For {{gracePeriodDays}} days the deletion can still be reversed. After {{deletionDate}} the group is permanently purged, and every membership and role assignment it carried is lost for good.",
    },
    action: {
      heading: "What you need to do",
      body:
        "<b>Was this group still in use?</b> Contact your IT service desk immediately with the group name above — recovery is only possible within the window, and re-creating the group later does not restore its memberships or the access they granted.<br><br><b>No longer needed?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Groups are reviewed as part of group lifecycle management — empty, ownerless and unused groups are removed to keep access grants traceable.",
      learnMoreUrl: null,
    },
  },

  // ── Enterprise app lifecycle ─────────────────────────────────
  // Sent to a service principal's OWNERS when an admin deletes it from the
  // Enterprise Apps page. The restore runs through PowerShell, not the
  // Entra admin center, so — like the group template — no portal CTA.
  "enterprise-app-deleted": {
    badge: { severity: "danger", label: "Notice" },
    title: "An enterprise app you own has been deleted",
    category: "Entra ID Enterprise App Management",
    greeting: "Hello {{ownerName}},",
    summary:
      "The enterprise app <b>{{appName}}</b>, which you own, was removed from the tenant by an administrator. Users and applications that relied on it have lost access to it.",
    facts: [
      { label: "App name", value: "{{appName}}" },
      { label: "Application (client) ID", value: "{{appId}}" },
      { label: "Publisher", value: "{{publisherName}}" },
      { label: "Current status", value: "Deleted (soft-deleted, recoverable)" },
    ],
    keyMessage: {
      severity: "critical",
      title: "Recoverable until {{deletionDate}}",
      text: "For {{gracePeriodDays}} days the deletion can still be reversed. After {{deletionDate}} the enterprise app is permanently purged.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still needed?</b> Contact the {{teamName}} now and quote the Application ID above — a restore is only possible until {{deletionDate}}.<br><br><b>No longer needed?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Enterprise apps are reviewed as part of application governance — apps that are no longer needed are removed to reduce the tenant's attack surface.",
      learnMoreUrl: null,
    },
  },

  // ── User lifecycle ───────────────────────────────────────────
  // Sent to the affected user's manager and/or sponsor when an admin
  // disables or deletes the account from the Users page. The recipient
  // is a responsible person (not the account holder), so — like the
  // guest templates — there is no portal CTA (managers/sponsors are
  // typically not directory admins).
  "user-disabled": {
    badge: { severity: "warning", label: "Notice" },
    title: "An account you are responsible for has been disabled",
    category: "Entra ID User Lifecycle Management",
    greeting: "Hello {{recipientName}},",
    summary:
      "The account <b>{{userName}}</b>, for which you are listed as manager or sponsor, was disabled and can no longer sign in to organizational resources.",
    facts: [
      { label: "Account name", value: "{{userName}}" },
      { label: "Sign-in name (UPN)", value: "{{userPrincipalName}}" },
      { label: "Job title", value: "{{jobTitle}}" },
      { label: "Department", value: "{{department}}" },
      { label: "Last sign-in", value: "{{lastSignInDate}} ({{daysInactive}})" },
      { label: "Current status", value: "Disabled" },
    ],
    keyMessage: {
      severity: "warning",
      title: "Permanent deletion on {{deletionDate}}",
      text: "The account stays disabled for {{gracePeriodDays}} days. If it is still needed, have it re-enabled before then — otherwise it is deleted.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Still needed?</b> Contact the {{teamName}} to have the account re-enabled.<br><br><b>No longer needed?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Accounts are disabled as part of user lifecycle management to keep tenant access current.",
      learnMoreUrl: null,
    },
  },

  "user-deleted": {
    badge: { severity: "danger", label: "Notice" },
    title: "An account you are responsible for has been deleted",
    category: "Entra ID User Lifecycle Management",
    greeting: "Hello {{recipientName}},",
    summary:
      "The account <b>{{userName}}</b>, for which you are listed as manager or sponsor, was deleted and can no longer sign in to organizational resources.",
    facts: [
      { label: "Account name", value: "{{userName}}" },
      { label: "Sign-in name (UPN)", value: "{{userPrincipalName}}" },
      { label: "Job title", value: "{{jobTitle}}" },
      { label: "Department", value: "{{department}}" },
      { label: "Last sign-in", value: "{{lastSignInDate}} ({{daysInactive}})" },
      { label: "Current status", value: "Deleted (soft-deleted, recoverable)" },
    ],
    keyMessage: {
      severity: "critical",
      title: "Recoverable until {{deletionDate}}",
      text: "For {{gracePeriodDays}} days the deletion can still be reversed. After {{deletionDate}} the account is permanently purged.",
    },
    action: {
      heading: "What you need to do",
      body: "<b>Was this account still needed?</b> Contact the {{teamName}} immediately with the sign-in name above — recovery is only possible within the window.<br><br><b>No longer needed?</b> No action required.",
      cta: null,
    },
    context: {
      text: "Accounts are removed as part of user lifecycle management to keep the directory current.",
      learnMoreUrl: null,
    },
  },

  "admin-onboarding-tap": {
    badge: { severity: "info", label: "Action required" },
    title: "Your new admin account is ready",
    category: "Privileged Access Onboarding",
    greeting: "Hello {{ownerName}},",
    summary:
      "Your administrative account <b>{{adminUpn}}</b> has been created. Before you can use it, you need to register <b>two passkeys</b> — one on your phone, one on the computer you work on.",
    facts: [
      { label: "Admin sign-in name", value: "{{adminUpn}}" },
      {
        label: "Temporary Access Pass",
        value:
          "<span style='font-family:Consolas,Menlo,monospace;font-size:15px;font-weight:bold;letter-spacing:1px;'>{{tapValue}}</span>",
      },
      { label: "Valid for", value: "<b>{{tapValidFor}}</b> — works once" },
    ],
    keyMessage: {
      severity: "warning",
      title: "This account signs in with device-bound passkeys only",
      text: "Passwords, push notifications, verification codes and synced passkeys (iCloud Keychain, Google Password Manager or similar) are blocked for sign-in by design. Your Temporary Access Pass works <b>once</b> and expires after {{tapValidFor}}.",
    },
    // The guide leads, the direct sign-in follows. A Temporary Access Pass
    // works once, so offering the sign-in first lets a recipient spend it
    // before anything has checked that the prerequisites are met — which is
    // how a setup ends with a consumed pass and no registered passkey.
    //
    // The body names no button and promises no guide. `documentUrl` is
    // per-tenant configuration and empty until an admin fills it in, so on an
    // unconfigured instance dropEmptyLinks removes the primary button — and
    // prose that pointed at it, or at a guide behind it, would then refer to
    // something the recipient cannot see, leaving the direct sign-in as the
    // only route and the text arguing against it. The steering is left to the
    // button labels, which are dropped together with their links.
    action: {
      heading: "What you need to do",
      body:
        "<b>Before you start:</b> have your <b>phone and your PC in front of you</b> and plan about <b>20 minutes</b> without interruption.<br><br>" +
        "The Temporary Access Pass above works <b>once</b> and is spent the moment you sign in — so begin only when you can finish in one go. " +
        "Go straight to signing in only for a repeat setup, when you already know the flow.",
      cta: {
        label: "Start setup",
        href: "{{documentUrl}}",
      },
      ctaSecondary: {
        label: "Sign in directly",
        href: "{{adminSetupUrl}}",
      },
    },
    // No steps block — the setup steps live in the guide the CTA opens.
    context: {
      label: "Why passkeys",
      text: "Admin accounts are prime phishing targets — that is why this account uses passkeys exclusively. Unlike passwords or app approvals, a passkey cannot be phished, guessed or reused: signing in only works from the device that physically holds it. Your two passkeys are equal sign-in methods, one on your phone and one on your PC; since neither can be synced or copied, losing one device never locks you out — sign in with the other and register a replacement yourself.",
      learnMoreUrl: null,
    },
  },

  // ── Baseline drift report (scheduled automation) ─────────────
  // Sent to the fixed recipients of the "Baseline drift report"
  // automation, and only when the drift picture changed since its last
  // run. Deliberately a SUMMARY: categories and catalog check names,
  // never a live setting value or a policy name — the recipients' office
  // mailboxes are the wrong place for a map of the tenant's weak spots.
  // The details stay in IDemFlow, which the button opens. Neutral badge:
  // the same template carries new drift and an all-clear, and the badge
  // colour is fixed at render time.
  "baseline-drift-changed": {
    badge: { severity: "info", label: "Configuration drift" },
    title: "The baseline check of your tenant has a new result",
    category: "IDemFlow Desired-State Baselines",
    greeting: "Hello,",
    summary:
      "The scheduled baseline check compared <b>{{tenantLabel}}</b> with its desired state, and the result differs from the previous check.",
    facts: [
      { label: "Tenant", value: '{{tenantLabel}}<br><span style="color:#6b7280;font-size:12px;">Tenant ID {{tenantId}}</span>' },
      { label: "Result", value: "{{driftHeadline}}" },
    ],
    // Grouped category cards, built per run (buildDriftCategoriesHtml).
    detailsHtml: "{{driftCategoriesBlock}}",
    keyMessage: null,
    action: {
      heading: "What you need to do",
      body:
        "Start with the first category under <b>Needs action</b>: they are sorted by severity. Open the Drift Overview in IDemFlow to see the affected settings, and remediate them there or in the Microsoft Entra admin center.",
      cta: {
        label: "Open Drift Overview",
        // Built from the "IDemFlow URL" setting; dropped while it is empty.
        href: "{{driftOverviewUrl}}",
      },
    },
    context: {
      text: "You receive this mail only when the result changes — drift that stays unchanged is not repeated. It lists no setting values or policy names on purpose; the details stay in IDemFlow.",
      learnMoreUrl: null,
    },
  },

  // ── Tenant Documentation (scheduled automation) ──────────────
  // Sent to the job's recipients once when a run fails and once when a run
  // succeeds again; a documentation change is never mailed (the commit is the
  // record). Title and summary are variables the job fills per event, so the
  // same content previews and test-sends like any other template. No detail:
  // the cause stays in the run history.
  "tenant-documentation-status": {
    badge: { severity: "info", label: "Tenant documentation" },
    title: "{{docsStatusTitle}}",
    category: "IDemFlow Tenant Documentation",
    greeting: "Hello,",
    summary: "{{docsStatusSummary}}",
    facts: [{ label: "Tenant", value: "{{tenantLabel}}" }],
    keyMessage: null,
    action: {
      heading: "What you need to do",
      body:
        "After a failure, open the job's run history in IDemFlow: it names the cause and, for a setup problem, the setup step to check. Until a run succeeds, the repository keeps the documentation of the last successful run.",
      cta: {
        label: "Open IDemFlow",
        href: "{{documentUrl}}",
      },
    },
    context: {
      text: "You receive this mail only when the job starts failing and when it works again. Changes to the documentation are not mailed: every commit in the repository records one.",
      learnMoreUrl: null,
    },
  },

  // ── Hard Deletion Protection (scheduled automation) ──────────
  // Sent to the job's fixed recipients only when a Live run protected at
  // least one object or failed (spec hard-deletion-protection-job, decision
  // 19). Counts per object type only, never a name: the list of T0 objects
  // is the map of weak spots the drift report keeps out of mailboxes too.
  // The names stay in the run history, which the button opens.
  "hard-deletion-protection": {
    badge: { severity: "info", label: "Hard Deletion Protection" },
    title: "The Hard Deletion Protection job has a new result",
    category: "IDemFlow Hard Deletion Protection",
    greeting: "Hello,",
    summary:
      "The scheduled Hard Deletion Protection job ran against <b>{{tenantLabel}}</b>. It sets Hard Deletion Protection on the T0 and T1 objects T0 Protection lists, which blocks their permanent deletion for seven days after a soft delete.",
    facts: [
      { label: "Tenant", value: "{{tenantLabel}}" },
      { label: "Result", value: "{{hdpHeadline}}" },
    ],
    // Counts per object type, built per run (buildHdpVariables).
    detailsHtml: "{{hdpCountsBlock}}",
    keyMessage: null,
    action: {
      heading: "What you need to do",
      body:
        "If the run stopped or a write failed, open the job's run history in IDemFlow: it names each object and the reason. Role-assignable groups are left out: protect them in the Microsoft Entra admin center.",
      cta: {
        label: "Open the run history",
        // Built from the "IDemFlow URL" setting; dropped while it is empty.
        href: "{{jobHistoryUrl}}",
      },
    },
    context: {
      text: "You receive this mail only when a run protected an object or failed. It names no objects on purpose; the details stay in IDemFlow.",
      learnMoreUrl: null,
    },
  },

  // ── Permission Watch (scheduled automation) ──────────────────
  // Sent to a watch's fixed recipients when a watched API permission or
  // Entra role has a new holder — and once when the watch starts, starts
  // failing, or works again. The mail of each event is built in code
  // (watchMailContent in automation-engine.cjs): only the greeting, the
  // category and the context line are taken from here; the badge, title,
  // summary, facts and action, and the document link, are not used.
  //
  // A deliberate exception to the drift report's summary-only rule: an
  // alert NAMES the new holder, the right and the path, because the people
  // responsible may have no IDemFlow access and must be able to judge the
  // grant from the mail alone. The first mail of a watch (the inventory)
  // stays a count: the full list of holders is exactly the map of weak spots
  // the drift report keeps out of mailboxes.
  "permission-watch": {
    badge: { severity: "info", label: "Permission Watch" },
    title: "Your Permission Watch has a new result",
    category: "IDemFlow Permission Watch",
    greeting: "Hello,",
    summary:
      "The watch <b>{{watchName}}</b> checked who holds the API permissions and Entra roles it covers in <b>{{tenantLabel}}</b>.",
    facts: [
      { label: "Tenant", value: "{{tenantLabel}}" },
      { label: "Watch", value: "{{watchName}}" },
      { label: "Result", value: "{{watchHeadline}}" },
      { label: "Details", value: "{{watchBlock}}" },
    ],
    keyMessage: null,
    action: {
      heading: "What you need to do",
      body:
        "Check every new grant listed above: was it requested and approved? If not, remove it in the Microsoft Entra admin center and find out who made it — the audit log is under Monitoring &amp; health → Audit logs.<br><br>" +
        "A watch that <b>could not check</b> the tenant usually lacks a permission of its backend identity; it keeps trying and tells you once it works again.",
      cta: {
        label: "Open IDemFlow",
        href: "{{documentUrl}}",
      },
    },
    context: {
      text: "You receive this mail only when something changed: a new holder, the watch's first check or a change of its settings, or a watch that stopped or resumed working. A holder that was already there is not repeated, and a removed right is not reported.",
      learnMoreUrl: null,
    },
  },

  // ── App Owner Attestation (scheduled automation) ─────────────
  // Sent to every reachable owner when a campaign starts: ONE digest per
  // owner listing all their app registrations ({{appListBlock}}, built and
  // escaped in automation-engine.cjs), and one button to the page where they
  // answer. The consequence line is built in the engine from fixed words and
  // the campaign's dates, because it depends on the job's deactivation switch.
  "app-attestation-start": {
    badge: { severity: "info", label: "Review requested" },
    title: "Are your app registrations still needed?",
    category: "App Owner Attestation",
    greeting: "Hello {{ownerName}},",
    summary:
      "Microsoft Entra lists you as an owner of the app registrations below. Please tell us by {{deadlineDate}} whether each one is still needed, so that apps nobody uses do not stay in the tenant.",
    facts: [
      { label: "Your app registrations", value: "{{appCount}}" },
      { label: "Answer by", value: "{{deadlineDate}}" },
    ],
    detailsHtml: "{{appListBlock}}",
    keyMessage: { severity: "warning", title: "", text: "{{consequenceText}}" },
    action: {
      heading: "",
      body: "",
      cta: { label: "Review my apps", href: "{{attestationUrl}}" },
    },
    context: {
      label: "How often",
      text: "This review runs every {{intervalMonths}} months.",
      learnMoreUrl: null,
    },
  },

  // Sent on each reminder day to every reachable owner who still has apps
  // without an answer: one digest listing only those apps, same frame and
  // variables as the start mail.
  "app-attestation-reminder": {
    badge: { severity: "warning", label: "Reminder" },
    title: "Your answer is still missing",
    category: "App Owner Attestation",
    greeting: "Hello {{ownerName}},",
    summary:
      "You have not yet told us whether the app registrations below are still needed. Please answer by {{deadlineDate}}.",
    facts: [
      { label: "Still waiting for your answer", value: "{{appCount}}" },
      { label: "Answer by", value: "{{deadlineDate}}" },
    ],
    detailsHtml: "{{appListBlock}}",
    keyMessage: { severity: "warning", title: "", text: "{{consequenceText}}" },
    action: {
      heading: "",
      body: "",
      cta: { label: "Review my apps", href: "{{attestationUrl}}" },
    },
    context: {
      label: "How often",
      text: "This review runs every {{intervalMonths}} months.",
      learnMoreUrl: null,
    },
  },

  // Sent to the job's identity-team recipients when a campaign starts and
  // some apps have no owner who can be reached by mail. Lists each such app
  // with the owners it does have and why they cannot be asked.
  "app-attestation-unreachable": {
    badge: { severity: "warning", label: "No reachable owner" },
    title: "App registrations nobody can be asked about",
    category: "App Owner Attestation",
    greeting: "Hello,",
    summary:
      "The attestation campaign started on {{campaignStart}}. The app registrations below have no owner who can be reached by mail, so nobody was asked about them. Please add an owner, or delete an app nobody needs.",
    facts: [
      { label: "Campaign start", value: "{{campaignStart}}" },
      { label: "Without a reachable owner", value: "{{unreachableCount}}" },
    ],
    detailsHtml: "{{appListBlock}}",
    keyMessage: { severity: "info", title: "", text: "These apps are never deactivated automatically." },
    action: {
      heading: "",
      body: "",
      cta: { label: "Open the campaign", href: "{{campaignUrl}}" },
    },
    context: null,
  },

  // Sent from the deadline day on to every reachable owner who still has apps
  // nobody has answered for: the last call, listing only those apps. The
  // consequence line is built in the engine (deactivation day, or the
  // identity team when deactivation is off).
  "app-attestation-final": {
    badge: { severity: "danger", label: "Last call" },
    title: "Today is the last day to answer",
    category: "App Owner Attestation",
    greeting: "Hello {{ownerName}},",
    summary: "You have not yet told us whether the app registrations below are still needed. Today is the last day.",
    facts: [{ label: "Still waiting for your answer", value: "{{appCount}}" }],
    detailsHtml: "{{appListBlock}}",
    keyMessage: { severity: "danger", title: "", text: "{{consequenceText}}" },
    action: {
      heading: "",
      body: "",
      cta: { label: "Review my apps", href: "{{attestationUrl}}" },
    },
    context: {
      label: "How often",
      text: "This review runs every {{intervalMonths}} months.",
      learnMoreUrl: null,
    },
  },

  // Sent to every reachable owner of the apps the job deactivated in a run
  // because nobody confirmed them: what was deactivated, that nothing was
  // deleted, and the two ways back.
  "app-attestation-deactivated": {
    badge: { severity: "warning", label: "Deactivated" },
    title: "Deactivated after the attestation deadline",
    category: "App Owner Attestation",
    greeting: "Hello {{ownerName}},",
    summary:
      "Each app registration below was deactivated today because nobody confirmed by {{deadlineDate}} that it is still needed. Nothing was deleted.",
    facts: [],
    detailsHtml: "{{appListBlock}}",
    keyMessage: {
      severity: "warning",
      title: "",
      text: "New sign-ins to a deactivated app fail; tokens issued before keep working until they expire. If an app is still needed, answer Still needed on the attestation page — it reactivates the app — or reactivate it in Microsoft Entra.",
    },
    action: {
      heading: "",
      body: "",
      cta: { label: "Review my apps", href: "{{attestationUrl}}" },
    },
    context: {
      label: "How often",
      text: "This review runs every {{intervalMonths}} months.",
      learnMoreUrl: null,
    },
  },

  // Sent once to the job's identity-team recipients the day after the
  // deadline (after that run's deactivations): the campaign's outcome in
  // counts, plus the deactivated and the still-open apps with their owners.
  "app-attestation-deadline": {
    badge: { severity: "info", label: "Results" },
    title: "The attestation answer deadline has passed",
    category: "App Owner Attestation",
    greeting: "Hello,",
    summary: "The campaign that started on {{campaignStart}} asked for answers by {{deadlineDate}}.",
    facts: [
      { label: "Still needed", value: "{{keptCount}}" },
      { label: "Deactivated by their owner", value: "{{deactivatedByOwnerCount}}" },
      { label: "Deactivated, no answer", value: "{{deactivatedNoAnswerCount}}" },
      { label: "Still open", value: "{{openCount}}" },
    ],
    detailsHtml: "{{appListBlock}}",
    keyMessage: null,
    action: {
      heading: "",
      body: "",
      cta: { label: "Open the campaign", href: "{{campaignUrl}}" },
    },
    context: {
      label: "How often",
      text: "This review runs every {{intervalMonths}} months.",
      learnMoreUrl: null,
    },
  },

  // ── App Credential Expiry Notifications (scheduled automation) ──
  // Sent to the owners of app registrations — or, for apps without a
  // reachable owner, to the job's fallback recipients — when client secrets
  // or certificates reach one of the job's reminder days. ONE mail per app,
  // to all its reachable owners together so they can agree by Reply all who
  // acts ({{credentialListBlock}}, built and escaped in automation-engine.cjs,
  // names the owners not mailed; the fallback mail lists several apps and
  // adds an Owners column). Neutral greeting and texts: the same template
  // reaches fallback recipients.
  "app-credentials-expiring": {
    badge: { severity: "warning", label: "Action required" },
    title: "App credentials expire soon",
    category: "App Credential Expiry",
    greeting: "Hello,",
    summary:
      "The client secrets and certificates below belong to app registrations you own or are responsible for, and they expire soon. When an app's credentials have all expired, it can no longer sign in.",
    facts: [{ label: "Credentials expiring soon", value: "{{credentialCount}}" }],
    detailsHtml: "{{credentialListBlock}}",
    keyMessage: {
      severity: "warning",
      title: "",
      text: "Add a new secret or certificate, update every place that uses it, then delete the old one. If you have already replaced a credential, ignore it here. If this mail went to more than one person, use Reply all to agree who takes care of each credential.",
    },
    action: { heading: "", body: "" },
    context: {
      label: "Why you get this",
      text: "You own this app in Microsoft Entra, or you are the contact for apps whose owners cannot be reached by mail.",
      learnMoreUrl: null,
    },
  },

  // Same recipients and table as the reminder, once, when the credentials
  // expired since the job's previous run.
  "app-credentials-expired": {
    badge: { severity: "critical", label: "Expired" },
    title: "App credentials expired",
    category: "App Credential Expiry",
    greeting: "Hello,",
    summary:
      "The client secrets and certificates below belong to app registrations you own or are responsible for, and they have expired. Anything still using them can no longer sign in as the app.",
    facts: [{ label: "Credentials expired", value: "{{credentialCount}}" }],
    detailsHtml: "{{credentialListBlock}}",
    keyMessage: {
      severity: "warning",
      title: "",
      text: "If an app still needs to sign in, add a new secret or certificate and update every place that uses it. Then delete the expired one. If you have already replaced a credential, ignore it here. If this mail went to more than one person, use Reply all to agree who takes care of each credential.",
    },
    action: { heading: "", body: "" },
    context: {
      label: "Why you get this",
      text: "You own this app in Microsoft Entra, or you are the contact for apps whose owners cannot be reached by mail.",
      learnMoreUrl: null,
    },
  },
};

module.exports = {
  renderStandardLayout,
  STANDARD_CONTENT,
};
