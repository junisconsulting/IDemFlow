/**
 * Tests for dropEmptyLinks (notification-templates.cjs).
 *
 * A template's call-to-action carries its URL as a placeholder, so the
 * layout renderer always emits the button — it cannot know at layout time
 * whether the admin has configured that URL. dropEmptyLinks runs after
 * variable substitution, where the answer is known, and removes links whose
 * URL resolved to nothing. Without it, an unset {{documentUrl}}
 * ships a button that goes nowhere to every recipient.
 *
 * The same mechanism switches the help strip on and off: it always renders
 * with {{faqUrl}}, and a template without a FAQ link loses the whole strip
 * rather than keeping a grey box around a dead button.
 */
import { describe, it, expect } from "vitest";
// CommonJS import — Vitest handles the CJS interop; tests/ is outside tsc -b.
import {
  buildAdminSetupUrl,
  dropEmptyLinks,
  formatTapValidity,
  injectPoweredByFooter,
  renderNotificationTemplate,
  renderStandardLayout,
} from "../notification-templates.cjs";

/** The CTA markup as renderStandardLayout emits it, with `href` substituted. */
function cta(href: string): string {
  return (
    `<div style="text-align:center;margin:24px 0;">\n` +
    `  <a href="${href}" style="display:inline-block;background-color:#0066cc;` +
    `color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:4px;` +
    `font-weight:bold;font-size:13px;">Open the setup guide</a>\n` +
    `</div>`
  );
}

describe("dropEmptyLinks", () => {
  it("keeps a call-to-action whose URL resolved", () => {
    const html = `<p>Intro</p>${cta("https://example.com/guide")}`;
    expect(dropEmptyLinks(html)).toBe(html);
  });

  it("removes the call-to-action and its wrapper when the URL is empty", () => {
    const result = dropEmptyLinks(`<p>Intro</p>${cta("")}<p>Outro</p>`);
    expect(result).toBe("<p>Intro</p><p>Outro</p>");
    // The wrapper carries 24px margins — leaving it behind would open a gap.
    expect(result).not.toContain("margin:24px 0");
  });

  it("removes an inline link with an empty URL but keeps its surroundings", () => {
    const result = dropEmptyLinks(
      `<p><b>Why:</b> Because. <a href="" style="color:#0066cc;">Learn more &rsaquo;</a></p>`,
    );
    expect(result).toBe("<p><b>Why:</b> Because.</p>");
  });

  it("leaves markup without empty links untouched", () => {
    const html = `<p>No links here at all.</p>`;
    expect(dropEmptyLinks(html)).toBe(html);
  });

  it("handles empty and null input", () => {
    expect(dropEmptyLinks("")).toBe("");
    expect(dropEmptyLinks(null)).toBe(null);
  });
});

describe("buildAdminSetupUrl", () => {
  const url = buildAdminSetupUrl("max.mustermann_admin@contoso.onmicrosoft.com");

  it("percent-encodes the UPN — an unescaped @ breaks the query string", () => {
    expect(url).toContain(
      "login_hint=max.mustermann_admin%40contoso.onmicrosoft.com",
    );
    expect(url).not.toContain("_admin@contoso");
  });

  it("percent-encodes the redirect URI", () => {
    expect(url).toContain("redirect_uri=https%3A%2F%2Fmysignins.microsoft.com");
  });

  it("forces the account chooser so a signed-in regular account is not reused", () => {
    expect(url).toContain("prompt=select_account");
  });

  it("targets the My Sign-Ins app on the common endpoint", () => {
    expect(url.startsWith(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?",
    )).toBe(true);
    expect(url).toContain("client_id=19db86c3-b2b9-44cc-b339-36da233a3be2");
    // Space-separated scopes travel as "+" in a query string.
    expect(url).toContain("scope=openid+profile");
  });

  it("returns an empty string without a UPN, so the button is dropped", () => {
    expect(buildAdminSetupUrl("")).toBe("");
    expect(buildAdminSetupUrl(undefined)).toBe("");
  });
});

describe("formatTapValidity", () => {
  it("keeps short lifetimes in hours", () => {
    expect(formatTapValidity(8)).toBe("8 hours");
    expect(formatTapValidity(48)).toBe("48 hours");
  });

  it("uses the singular for a one-hour pass", () => {
    expect(formatTapValidity(1)).toBe("1 hour");
  });

  it("switches to days beyond two days — a 30-day pass is not '720 hours'", () => {
    expect(formatTapValidity(720)).toBe("30 days");
    expect(formatTapValidity(72)).toBe("3 days");
  });

  it("returns an empty string rather than 'NaN hours' for broken input", () => {
    expect(formatTapValidity(undefined)).toBe("");
    expect(formatTapValidity("abc")).toBe("");
    expect(formatTapValidity(0)).toBe("");
  });
});

describe("renderNotificationTemplate with a two-button action", () => {
  // Rendered through the real layout, so the test pins the behaviour of the
  // shipped renderer rather than a hand-written fixture.
  const inner = renderStandardLayout({
    badge: { severity: "info", label: "Action required" },
    title: "Your new admin account is ready",
    category: "Privileged Access Onboarding",
    greeting: "Hello {{ownerName}},",
    summary: "Account {{adminUpn}} created.",
    facts: [{ label: "Sign-in name", value: "{{adminUpn}}" }],
    keyMessage: null,
    action: {
      heading: "What you need to do",
      body: "Start the setup.",
      cta: { label: "Admin Setup", href: "{{adminSetupUrl}}" },
      ctaSecondary: { label: "How to", href: "{{documentUrl}}" },
    },
    context: null,
  });

  // The centered wrapper the two buttons live in. Matched exactly: the help
  // strip below carries the same 24px margins, so a substring check on the
  // margin alone can no longer tell the two apart.
  const BUTTON_ROW = '<div style="text-align:center;margin:24px 0;">';

  const render = (adminSetupUrl: string, documentUrl: string, faqUrl = "") =>
    renderNotificationTemplate(inner, "{{mailBody}}", {
      ownerName: "Max",
      adminUpn: "max_admin@contoso.com",
      adminSetupUrl,
      documentUrl,
      faqUrl,
    });

  it("renders both buttons when both URLs resolve", () => {
    const html = render("https://login.microsoftonline.com/x", "https://guide");
    expect(html).toContain('href="https://login.microsoftonline.com/x"');
    expect(html).toContain('href="https://guide"');
    expect(html).toContain("Admin Setup");
    expect(html).toContain("How to");
  });

  it("keeps the primary button when only the document link is missing", () => {
    const html = render("https://login.microsoftonline.com/x", "");
    expect(html).toContain("Admin Setup");
    expect(html).not.toContain("How to");
    expect(html).not.toContain('href=""');
    // The row itself must survive — the primary button still lives in it.
    expect(html).toContain(BUTTON_ROW);
  });

  it("keeps the secondary button when only the setup link is missing", () => {
    const html = render("", "https://guide");
    expect(html).toContain("How to");
    expect(html).not.toContain("Admin Setup");
    expect(html).not.toContain('href=""');
  });

  it("drops the whole button row when neither URL resolves", () => {
    const html = render("", "");
    expect(html).not.toContain('href=""');
    expect(html).not.toContain(BUTTON_ROW);
    // The action body itself must survive — only the buttons go.
    expect(html).toContain("Start the setup.");
  });

  describe("help strip", () => {
    it("renders with the FAQ button when the template carries a FAQ link", () => {
      const html = render("https://setup", "https://guide", "https://guide#faq");
      expect(html).toContain('href="https://guide#faq"');
      expect(html).toContain("Open the FAQ");
      expect(html).toContain("Something not working?");
    });

    it("drops the strip whole when the FAQ link is unset — no orphaned text", () => {
      const html = render("https://setup", "https://guide");
      expect(html).not.toContain("Something not working?");
      expect(html).not.toContain("Open the FAQ");
      expect(html).not.toContain('data-slot="help"');
      expect(html).not.toContain('href=""');
    });

    it("survives a dead document link elsewhere in the mail", () => {
      // The regression this guards: a cleanup pass that spans from the strip
      // to the next empty href would swallow the strip and everything
      // between it and that link.
      const html = render("https://setup", "", "https://guide#faq");
      expect(html).not.toContain("How to");
      expect(html).toContain("Open the FAQ");
      expect(html).toContain('href="https://guide#faq"');
    });

    it("sits below the action block, above the contact block", () => {
      const html = render("https://setup", "https://guide", "https://guide#faq");
      expect(html.indexOf("Start the setup.")).toBeLessThan(
        html.indexOf("Something not working?"),
      );
      expect(html.indexOf("Something not working?")).toBeLessThan(
        html.indexOf("{{contactBlock}}"),
      );
    });
  });
});

describe("renderStandardLayout for mails built in code", () => {
  // The Permission Watch's start and recovery mails have nothing to do but
  // still offer a link, and its alert carries holder cards below the facts.
  const html = renderStandardLayout({
    badge: { severity: "neutral", label: "Watch working again" },
    title: "Works again",
    facts: [{ label: "Tenant", value: "Contoso" }],
    detailsHtml: "<div>card</div>",
    action: { cta: { label: "Open IDemFlow", href: "https://idemflow" } },
  });

  it("renders the buttons without an action box", () => {
    expect(html).toContain('<div style="text-align:center;margin:24px 0;">');
    expect(html).toContain('href="https://idemflow"');
    expect(html).not.toContain("What you need to do");
  });

  it("puts the details block after the facts and colours the neutral badge grey", () => {
    expect(html.indexOf("</table>")).toBeLessThan(html.indexOf("<div>card</div>"));
    expect(html).toContain("background-color:#4b5563");
  });
});

describe("injectPoweredByFooter", () => {
  // Text only: an image would make every recipient's mail client request it
  // from wherever it is hosted, on every opened mail of every instance.
  it("adds a text-only footer before </body>", () => {
    const html = injectPoweredByFooter("<html><body><p>Hi</p></body></html>");
    expect(html).toMatch(/Powered by <b[^>]*>IDemFlow<\/b><\/div><\/body>/);
    expect(html).not.toContain("<img");
  });
});
