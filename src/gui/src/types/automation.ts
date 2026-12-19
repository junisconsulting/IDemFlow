import type { Tier } from "@/lib/tiers";
import type { OperationalCategory } from "@/lib/operationalCategories";
import type { DriftSeverity } from "@/types/baselines";

/** Execution status of an automation */
export type AutomationStatus = "enabled" | "disabled" | "failed" | "running" | "not_configured";

/** Execution mode — dry-run queries real data but skips write actions */
export type ExecutionMode = "dry-run" | "live";

/** Schedule frequency options presented to the admin */
export type ScheduleFrequency = "quarterHourly" | "hourly" | "daily" | "weekly" | "monthly" | "manual";

/** One check of the drift report's last result (spec drift-signal, decision 2b) */
export interface DriftCheckResult {
  categoryId: string;
  categoryName: string;
  resourceKey: string;
  /** The check's name as the catalog names it */
  name: string;
  /** Worst severity when it drifts; null when never read drifting */
  severity: DriftSeverity | null;
  /** Drifted findings; 0 for an unreadable check never seen drifting */
  findings: number;
  /** ISO time of the first run that found it drifting; null for an unreadable check never seen drifting */
  since: string | null;
  /** Could not be read in this run */
  unreadable?: true;
}

/** The drift report's last result: written by every successful run, independent of its mail */
export interface DriftResult {
  /** ISO time of the run */
  checkedAt: string;
  /** Drifted checks plus unreadable ones; licence-gated checks are left out */
  checks: DriftCheckResult[];
}

/** One new holder of a T0 right the T0 Rights Watch found (spec t0-rights-watch, decision 10b) */
export interface T0HolderEntry {
  /** Right + holder + path: Permission Check's row key */
  key: string;
  /** The holder's display name */
  holder: string;
  /** The holder's kind as the watch mail names it */
  holderType: string;
  right: string;
  path: string;
  /** Who granted it, from the run's audit lookup; null when unknown */
  grantedBy: string | null;
  /** ISO time of the run that first found it */
  foundAt: string;
  /** Its path could not be read at the previous run, so the grant may be older (code review) */
  mayBeOlder?: true;
}

/** The T0 Rights Watch's last result: written by every successful run, independent of its mail */
export interface T0WatchResult {
  /** ISO time of the run */
  checkedAt: string;
  /** New holders of the last 7 days, newest first */
  entries: T0HolderEntry[];
  /** Labels of the paths this run could not read */
  unreadable: string[];
}

/** Day of week for weekly schedules */
export type WeekDay = "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";

/** Schedule configuration for an automation */
export interface AutomationSchedule {
  frequency: ScheduleFrequency;
  /** Hour of execution in UTC (0-23); ignored for hourly schedules */
  timeUtc: number;
  /** Interval for hourly schedules (1, 4 or 12), aligned to 00:00 UTC */
  everyHours?: number;
  /** Day of week for weekly schedules */
  dayOfWeek?: WeekDay;
  /** Day of month for monthly schedules (1-28) */
  dayOfMonth?: number;
}

/** Parameter definition for an automation template */
export interface AutomationParameterDef {
  /** Unique key for this parameter */
  key: string;
  /** Human-readable label */
  label: string;
  /** Help text displayed below the input */
  description: string;
  /** Input type — matches the parameter `type` values the backend templates
   *  declare (see automation-templates.cjs). "app-picker" and "date" are used
   *  by the orphaned-app-cleanup template (excludedApps / createdBeforeDate),
   *  "rights-picker" by Permission Watch (a JSON list of Permission Check
   *  requests), "select" by Tenant Documentation (its illustration provider,
   *  one of `options`). */
  type: "number" | "text" | "boolean" | "user-picker" | "app-picker" | "date" | "rights-picker" | "select";
  /** The values a "select" offers, each with its label */
  options?: { value: string; label: string }[];
  /** Default value */
  defaultValue: number | string | boolean;
  /** Minimum value (for number type) */
  min?: number;
  /** Maximum value (for number type) */
  max?: number;
}

/** An automation configuration stored in the backend */
export interface Automation {
  id: string;
  /** Human-readable name */
  name: string;
  /** Description of what this automation does */
  description: string;
  /** Template identifier (e.g., "inactive-guest-cleanup") */
  templateId: string;
  /** Current status */
  status: AutomationStatus;
  /** Tier of resources this automation affects */
  tier: Tier;
  /** Schedule configuration (absent for not_configured placeholders) */
  schedule?: AutomationSchedule;
  /** Execution mode: dry-run (safe preview) or live (real changes) */
  executionMode?: ExecutionMode;
  /** User-configured parameter values */
  parameters: Record<string, number | string | boolean>;
  /** ISO timestamp of the last execution (null if never run) */
  lastRunAt: string | null;
  /** Result of the last execution */
  lastRunStatus: "success" | "failed" | "partial" | null;
  /** ISO timestamp of the next scheduled run (null if paused or manual) */
  nextRunAt: string | null;
  /**
   * The run in progress, while `status` is "running": when it started, the
   * step a job that reports steps is in, and since when (run progress spec 6).
   */
  currentRun?: { startedAt: string; step?: string; stepSince: string; trigger?: "manual" | "scheduled" };
  /** ISO timestamp when the automation was created */
  createdAt: string;
  /**
   * When true and the automation runs in Dry Run mode, the engine still
   * sends a *preview copy* of every notification mail it would have sent
   * in Live mode — redirected to the Dry-Run preview recipients from
   * Settings (and, in delegated mode, the UPN of the signed-in admin
   * who clicked "Run Now"). The preview is clearly marked with a
   * "[DRY RUN PREVIEW]" subject prefix and a red banner at the top of
   * the body so it cannot be mistaken for a real production mail.
   *
   * Default: undefined (treated as false). Deploy dialogs for new
   * built-in templates pre-select this on the first deployment so the
   * admin's first Dry Run already exercises the mail path end-to-end.
   */
  sendDryRunPreview?: boolean;
  /**
   * Operational category — the admin's declared intent for this
   * automation ("why does it exist"). One of:
   *   Lifecycle / Monitoring / Hygiene / Compliance / Provisioning.
   *
   * Single-select: forced to one value so the vocabulary stays
   * scannable in the sticky first column and the filter popover
   * reads unambiguously ("show me Hygiene" = exactly the Hygiene
   * automations, never the overlap set).
   *
   * Inherited from the template at deploy time but freely editable
   * on the detail page. A missing or unknown value reads as
   * "monitoring" (resolveOperationalCategory).
   */
  operationalCategory?: OperationalCategory;
  /**
   * What the engine remembers between runs, one slot per execution mode.
   * Its shape depends on the template (a Permission Watch snapshot, the
   * drift report's last result), so it is read only for the template that
   * wrote it.
   */
  driftState?: Partial<Record<ExecutionMode, unknown>>;
  /** The drift report's last result (spec drift-signal); written by the engine only */
  driftResult?: DriftResult;
  /** The T0 Rights Watch's last result (spec t0-rights-watch); written by the engine only */
  t0WatchResult?: T0WatchResult;
}

/**
 * A side-effect entry nested under a primary action (e.g. one notification
 * email sent for the parent app's disable action). Children share the same
 * shape as the parent minus further nesting — only one level is supported.
 */
export interface AutomationRunActionChild {
  /** Display name of the side-effect target (e.g. owner name) */
  resourceName: string;
  /** Secondary identifier (email, UPN) */
  resourceIdentifier: string;
  /** What was done (e.g. "Notify owner") */
  action: string;
  /** Whether it succeeded */
  result: "success" | "failed";
  /** Error message if failed */
  error?: string;
}

/** Outcome of a single action within an execution run */
export interface AutomationRunAction {
  /** Display name of the affected resource */
  resourceName: string;
  /** Secondary identifier (email, UPN) */
  resourceIdentifier: string;
  /** What was done */
  action: string;
  /** Whether it succeeded */
  result: "success" | "failed";
  /** Error message if failed */
  error?: string;
  /**
   * Side-effect entries grouped under this action — e.g. owner notifications
   * sent because of a primary disable action. When present, the run history
   * UI renders these as nested rows under the parent so admins can see at a
   * glance which app was touched and what happened to it. Absent on legacy
   * run entries (those render as flat top-level rows).
   */
  children?: AutomationRunActionChild[];
}

/** A single execution run of an automation */
export interface AutomationRun {
  /** Monotonic run number (human-readable, not a GUID) */
  runNumber: number;
  /** ISO timestamp when the run started */
  startedAt: string;
  /** ISO timestamp when the run completed */
  completedAt: string;
  /** How the run was triggered */
  trigger: "scheduled" | "manual";
  /** Overall result */
  status: "success" | "failed" | "partial";
  /** Number of resources processed */
  processedCount: number;
  /** Individual actions taken during this run */
  actions: AutomationRunAction[];
}

/** Template summary returned by the backend /api/automation-templates endpoint */
export interface AutomationTemplateSummary {
  id: string;
  name: string;
  tier: Tier;
  /**
   * Identifier of the resource type this template targets (e.g.
   * "guest-users", "app-registrations", "admin-accounts"). The
   * Automations page's Resource Type column filters rows by it.
   */
  resourceTypeId: string;
  /**
   * Default operational category for automations instantiated from
   * this template. Admins override per-automation at deploy time,
   * but this is what the deploy-dialog Select pre-fills.
   */
  operationalCategory?: OperationalCategory;
  requiredPermissions: string[];
  parameters: AutomationParameterDef[];
  /**
   * The template changes nothing in the tenant (e.g. the baseline drift
   * report) — its Live mode only means the real recipients get the mail,
   * so the "real tenant changes" warnings must not show.
   */
  readOnly?: boolean;
  /** The template may run every 15 minutes (spec drift-signal, decision 13) */
  allowQuarterHourly?: boolean;
  /**
   * What a read-only template's Live mode does, when it is more than mailing
   * the recipients on a changed result (e.g. "commits the documentation to
   * your repository; …"). On a tenant-changing template, a sentence naming its
   * own change (e.g. "Sets Hard Deletion Protection …"), shown instead of the
   * generic write wording. Replaces that default wording wherever Live is described.
   */
  liveEffect?: string;
  /**
   * The template runs only with the backend's own identity. In delegated
   * mode Run Now would request its application permissions as delegated
   * scopes the SPA app registration does not carry.
   */
  requiresBackendIdentity?: boolean;
  /** The schedule the deploy page pre-selects, when not the page default. */
  defaultSchedule?: AutomationSchedule;
}
