import type { NotificationContent } from "@/types/notificationContent";

/** A variable available for substitution inside a notification template */
export interface TemplateVariable {
  /** Variable name as used in the template (without braces) */
  key: string;
  /** Sample value shown in the variables panel and used in previews */
  sample: string;
  /** Human-readable description of what this variable represents */
  description: string;
}

/** A notification email template stored on the backend */
export interface NotificationTemplate {
  /** Stable identifier used in API paths (e.g., "inactive-apps-disabled") */
  key: string;
  /** Human-readable name shown in the Settings UI */
  name: string;
  /**
   * Lifecycle domain the template belongs to (e.g. "App Registrations",
   * "Guest Accounts", "Devices"). Server-derived, not user-editable —
   * used to group templates in the Settings template list.
   */
  category?: string;
  /**
   * Whether the admin has edited this template away from its shipped
   * default. Server-derived — drives the "changed" indicator in the list.
   */
  isCustomized?: boolean;
  /** What the template is used for */
  description: string;
  /** Subject line with {{variables}} */
  subject: string;
  /**
   * HTML body with {{variables}}. Under the standardized content model
   * this is GENERATED from `content` by the backend layout renderer — it
   * is not edited directly. Kept on the type because the render/preview
   * responses still return it.
   */
  body: string;
  /**
   * The standardized content model — the single source of truth the form
   * editor binds to. The `body` above is derived from it.
   */
  content?: NotificationContent;
  /**
   * Document this mail links to — a setup guide, a guest policy, a usage
   * policy. Referenced from the content as {{documentUrl}} (typically the
   * call-to-action button). Deliberately NOT part of `content`: it is
   * per-tenant configuration, so setting it must not mark the template as
   * customized, and "Reset to default" keeps it. Empty = no link, and the
   * server drops the button from the rendered mail.
   */
  documentUrl?: string;
  /**
   * Self-service help for this mail, referenced as {{faqUrl}}. Setting it
   * adds a "Something not working?" block with a button below the steps;
   * empty drops that block entirely. Same per-tenant handling as
   * `documentUrl` above — outside `content`, survives a reset.
   */
  faqUrl?: string;
  /** Available variables for substitution */
  variables: TemplateVariable[];
  /** ISO timestamp of the last edit (set by the server) */
  updatedAt?: string;
}
