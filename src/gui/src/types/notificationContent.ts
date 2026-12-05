/**
 * The standardized notification content model.
 *
 * Every notification template is described by a `NotificationContent`
 * object — a fixed set of typed slots, NOT free-form HTML. The backend
 * layout renderer (`notification-layout.cjs` → `renderStandardLayout`)
 * turns it into the email. This is the single source of truth the form
 * editor binds to.
 *
 * Keep this type in sync with the schema documented in
 * `notification-layout.cjs`.
 */

/** Criticality preset — drives the badge / key-message callout colour. */
export type ContentSeverity = "warning" | "critical" | "danger" | "info";

/** Header status badge: a colour-filled, labelled pill above the title. */
export interface ContentBadge {
  severity: ContentSeverity;
  /** Short uppercase-rendered label, e.g. "Action required", "Notice". */
  label: string;
}

/** One row of the facts table identifying the affected object. */
export interface ContentFact {
  label: string;
  value: string;
}

/** The one unmissable callout — a deadline, grace period or consequence. */
export interface ContentKeyMessage {
  severity: ContentSeverity;
  title: string;
  text: string;
}

/** A single call-to-action button. */
export interface ContentCta {
  label: string;
  href: string;
}

/**
 * The "what you need to do" block — one action, up to two buttons.
 *
 * Both buttons render in a single centred row: `cta` filled in the brand
 * colour, `ctaSecondary` outlined beside it. Put the action you want taken
 * first into `cta`. A button whose URL resolves to an empty string is
 * dropped from the rendered mail rather than sent as a dead link.
 */
export interface ContentAction {
  heading: string;
  body: string;
  /** Primary button — filled, brand-coloured. */
  cta: ContentCta | null;
  /** Optional second button — outlined, rendered next to the primary. */
  ctaSecondary?: ContentCta | null;
}

/**
 * Optional compressed numbered walkthrough rendered below the action block —
 * for recipients who act straight from the mail instead of opening the
 * linked guide. Items are HTML strings, rendered as an ordered list.
 */
export interface ContentSteps {
  heading: string;
  items: string[];
}

/** One-line rationale shown small near the end, with an optional link. */
export interface ContentContext {
  text: string;
  learnMoreUrl: string | null;
  /** Bold lead-in before the text, e.g. "Why passkeys". Omitted/empty falls
   *  back to the neutral "Why this happens" in the layout renderer. */
  label?: string;
}

/** The full content of one standardized notification template. */
export interface NotificationContent {
  /** Header status badge. */
  badge: ContentBadge;
  /** Header title (H2) — rendered in the brand colour. */
  title: string;
  /** Header subtitle — the process category. */
  category: string;
  /** Greeting line, e.g. "Hello {{ownerName}},". */
  greeting: string;
  /** 1–2 sentence lede: what happened, to which object, the one-line why. */
  summary: string;
  /** Facts table rows. */
  facts: ContentFact[];
  /** Optional deadline / consequence callout. */
  keyMessage: ContentKeyMessage | null;
  /** The single action block. */
  action: ContentAction;
  /** Optional compressed numbered walkthrough below the action block. */
  steps?: ContentSteps | null;
  /** Optional one-line rationale. */
  context: ContentContext | null;
}
