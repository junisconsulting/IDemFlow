/**
 * The start page's view of IDemFlow's own jobs (spec ui-refocus, decisions
 * 18, 18a, 19; spec dashboard-priorities, decisions 30-35): which threshold a
 * finding takes from a job, the Automate card's jobs and their states, and
 * the last results of the drift report (spec drift-signal) and of the T0
 * Rights Watch (spec t0-rights-watch).
 *
 * Pure: the automations and templates the backend answered go in, plain data
 * comes out, so the rules are unit-tested and the page only renders.
 */

import type {
  Automation,
  AutomationSchedule,
  AutomationTemplateSummary,
  DriftCheckResult,
  DriftResult,
  T0HolderEntry,
  T0WatchResult,
} from "@/types/automation";
import type { DriftSeverity } from "@/types/baselines";

/**
 * One data source of the start page as its read delivers it (decisions 23,
 * 24): still loading, failed (the reason, with "try again"), refused (the
 * sentence naming the missing role or licence, e.g. "needs Reports Reader"),
 * or read.
 */
export type SourceState =
  | { state: "loading" }
  | { state: "failed"; reason: string }
  | { state: "refused"; reason: string }
  | { state: "ok" };

/**
 * A source that carries a value once read. `refreshFailed`: a later reload
 * failed while the older value stays shown (spec dashboard-priorities,
 * decision 25), so the notice offers "Try again" for it.
 */
export type Source<T> =
  | Exclude<SourceState, { state: "ok" }>
  | { state: "ok"; value: T; refreshFailed?: string };

/** What the backend answered for the jobs: deployed automations and the template catalog. */
export interface Jobs {
  automations: readonly Automation[];
  templates: readonly AutomationTemplateSummary[];
}

/** What the automations hook reports, as the start page reads it. */
export interface JobsRead {
  isLoading: boolean;
  error: string | null;
  /** The backend refused the automations (no IDemFlow Operator): a fact to name, not a failure to retry. */
  refused: boolean;
  templatesLoaded: boolean;
  templatesError: string | null;
  automations: readonly Automation[];
  templates: readonly AutomationTemplateSummary[];
}

/**
 * The jobs as a start-page source (decisions 18a, 23, 27): loading until both
 * lists answered; refused when the backend refused the automations, failed
 * when either list failed, so no job is named by its template id and no
 * threshold quietly falls back while the catalog is unread.
 */
export function jobsSource(read: JobsRead): Source<Jobs> {
  if (read.isLoading || (!read.error && !read.templatesLoaded)) return { state: "loading" };
  if (read.error) return { state: read.refused ? "refused" : "failed", reason: read.error };
  if (read.templatesError) return { state: "failed", reason: read.templatesError };
  return { state: "ok", value: { automations: read.automations, templates: read.templates } };
}

/** The thresholds a tile takes from a job (decisions 18a, 19). */
export type ThresholdKind = "inactiveApps" | "inactiveGuests" | "pendingGuests" | "inactiveAdmins" | "expiringCredentials";

/**
 * Which job parameter gives which threshold, and the template default it falls
 * back to when the jobs cannot be read (no IDemFlow Operator role): the same
 * values the backend's templates declare.
 */
const THRESHOLDS: Record<ThresholdKind, { templateId: string; key: string; fallback: number }> = {
  inactiveApps: { templateId: "inactive-app-notifications", key: "inactivityThresholdDays", fallback: 90 },
  inactiveGuests: { templateId: "inactive-guest-cleanup", key: "inactivityThresholdDays", fallback: 90 },
  pendingGuests: { templateId: "pending-guest-cleanup", key: "pendingThresholdDays", fallback: 28 },
  inactiveAdmins: { templateId: "revoke-admin-account-sessions", key: "inactiveDaysThreshold", fallback: 14 },
  // Decision 19: the largest of the reminder days ("30, 14, 7, 1")
  expiringCredentials: { templateId: "app-credential-expiry", key: "reminderDays", fallback: 30 },
};

/** A tile's threshold in days, and whether a deployed job set it or a template default did. */
export interface Threshold {
  days: number;
  fromJob: boolean;
}

/**
 * A parameter value as a number of days: the largest of a comma-separated
 * list (the reminder days), else the number itself. Null when it holds none,
 * e.g. an empty reminder list, or a value below 1, which no list filter takes,
 * so the next source decides.
 */
function parameterDays(value: number | string | boolean | undefined): number | null {
  if (value === undefined || typeof value === "boolean") return null;
  const days = String(value).split(/[\s,]+/).filter(Boolean).map(Number);
  const max = Math.max(...days);
  return days.length > 0 && Number.isInteger(max) && max >= 1 ? max : null;
}

/** A switched-on automation: enabled, or running now (its status is restored after the run). */
function isActive(a: Automation): boolean {
  return a.status === "enabled" || a.status === "running";
}

/**
 * Decision 15b: the last run failed ("partial" does not count) and the
 * automation is switched on; a switched-off one counts as switched off, never
 * as failed.
 */
export function lastRunFailed(a: Automation): boolean {
  return isActive(a) && a.lastRunStatus === "failed";
}

/**
 * The automations of a template that count (decision 18a): the enabled ones,
 * else every deployed one.
 */
function countingAutomations(automations: readonly Automation[], templateId: string): Automation[] {
  const deployed = automations.filter((a) => a.templateId === templateId);
  const active = deployed.filter(isActive);
  return active.length > 0 ? active : deployed;
}

/**
 * A tile's threshold (decisions 18, 18a, 19): the smallest value among the
 * automations that count, else the template default. Null while the jobs are
 * loading, so a tile never shows a number its threshold is about to change;
 * jobs that cannot be read fall back to the default.
 */
export function threshold(jobs: Source<Jobs>, kind: ThresholdKind): Threshold | null {
  const { templateId, key, fallback } = THRESHOLDS[kind];
  if (jobs.state === "loading") return null;
  if (jobs.state !== "ok") return { days: fallback, fromJob: false };
  const set = countingAutomations(jobs.value.automations, templateId)
    .map((a) => parameterDays(a.parameters[key]))
    .filter((d): d is number => d !== null);
  if (set.length > 0) return { days: Math.min(...set), fromJob: true };
  const template = jobs.value.templates.find((t) => t.id === templateId);
  const days = parameterDays(template?.parameters.find((p) => p.key === key)?.defaultValue);
  return { days: days ?? fallback, fromJob: false };
}

/**
 * A job's state on the Automate card (spec dashboard-priorities, decision 32):
 * live when a switched-on automation runs live, Dry Run when one is switched
 * on, switched off when it is deployed but nothing of it is switched on.
 */
export type JobState = "notSetUp" | "off" | "dryRun" | "live";

/** One job of the Automate card. */
export interface AutomateJob {
  templateId: string;
  name: string;
  state: JobState;
  /** Its deploy page when not set up, else the automation "Open" goes to (decision 33). */
  link: string;
}

/** The Baseline Drift Report's template (spec drift-signal). */
export const DRIFT_TEMPLATE_ID = "baseline-drift-report";

/** The T0 Rights Watch's template (spec t0-rights-watch). */
export const T0_WATCH_TEMPLATE_ID = "t0-rights-watch";

/**
 * The nine core jobs, in the order of the levels they cover (decision 31;
 * spec drift-signal, decision 12; spec t0-rights-watch, decision 16):
 * credentials (High), admin accounts (High), configuration drift (High), new
 * T0 holders (High), owners, then the four clean-up jobs.
 */
export const AUTOMATE_JOBS: readonly string[] = [
  "app-credential-expiry",
  "revoke-admin-account-sessions",
  DRIFT_TEMPLATE_ID,
  T0_WATCH_TEMPLATE_ID,
  "app-owner-attestation",
  "inactive-guest-cleanup",
  "pending-guest-cleanup",
  "inactive-app-notifications",
  "orphaned-app-cleanup",
];

/** Display name of a template: the catalog's, else a deployed automation's, else its id. */
function templateName(jobs: Jobs, templateId: string): string {
  return (
    jobs.templates.find((t) => t.id === templateId)?.name ??
    jobs.automations.find((a) => a.templateId === templateId)?.name ??
    templateId
  );
}

/**
 * One template's job (decisions 32, 33). Of several automations, a live one
 * that is switched on wins, whatever its last run (a failure is a High row);
 * else a switched-on one in Dry Run (an unset mode runs as Dry Run); else the
 * first deployed one, switched off. "Open" goes to the automation that gave
 * the state, so a switched-off job is opened, never deployed a second time.
 */
function automateJob(jobs: Jobs, templateId: string): AutomateJob {
  const name = templateName(jobs, templateId);
  const deployed = jobs.automations.filter((a) => a.templateId === templateId);
  const active = deployed.filter(isActive);
  const live = active.find((a) => a.executionMode === "live");
  if (live) return { templateId, name, state: "live", link: `/automations/${live.id}` };
  if (active.length > 0) return { templateId, name, state: "dryRun", link: `/automations/${active[0].id}` };
  if (deployed.length > 0) return { templateId, name, state: "off", link: `/automations/${deployed[0].id}` };
  return { templateId, name, state: "notSetUp", link: `/automations/templates/${templateId}/deploy` };
}

/** The Automate card's content: the nine jobs, how many run live, and the first open one (decisions 30-33). */
export interface Automate {
  jobs: AutomateJob[];
  live: number;
  next: AutomateJob | null;
}

/** The Automate card from the jobs the backend answered. */
export function automate(jobs: Jobs): Automate {
  const list = AUTOMATE_JOBS.map((id) => automateJob(jobs, id));
  return {
    jobs: list,
    live: list.filter((j) => j.state === "live").length,
    next: list.find((j) => j.state !== "live") ?? null,
  };
}

// ── A job's last result: the drift report (spec drift-signal, decisions 8-11a,
// 16-17) and the T0 Rights Watch (spec t0-rights-watch, decisions 14, 15) ──

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * How often a schedule runs, in ms, for telling a stale result (decision
 * 11a): null for a manual job, which has no interval to miss. An hourly
 * interval the picker does not offer runs every 4 hours, as the backend's
 * computeNextRunAt does; a month counts as 31 days.
 */
export function scheduleInterval(schedule: AutomationSchedule | undefined): number | null {
  switch (schedule?.frequency) {
    case "quarterHourly":
      return 15 * MINUTE;
    case "hourly":
      return (schedule.everyHours !== undefined && [1, 4, 12].includes(schedule.everyHours) ? schedule.everyHours : 4) * HOUR;
    case "daily":
      return 24 * HOUR;
    case "weekly":
      return 7 * 24 * HOUR;
    case "monthly":
      return 31 * 24 * HOUR;
    default:
      return null;
  }
}

/**
 * Where a scheduled job with a stored result stands, for the start page's
 * rows and the Drift Overview's block (spec drift-signal, decisions 8, 9, 17):
 * no job set up; every job switched off (`link` opens the first); switched on
 * and never ran; or the result of the switched-on jobs with the interval of
 * the job whose result is newest. `failedAt`: the time of a failed last run,
 * of that job (or of any switched-on job while none has a result yet).
 */
export type JobSignal<R> =
  | { state: "notSetUp" }
  | { state: "off"; link: string }
  | { state: "neverRan"; failedAt: string | null }
  | { state: "ran"; result: R; intervalMs: number | null; failedAt: string | null };

/** The scheduled drift check's state (spec drift-signal). */
export type DriftSignal = JobSignal<DriftResult>;

/** The T0 Rights Watch's state (spec t0-rights-watch). */
export type T0WatchSignal = JobSignal<T0WatchResult>;

/** The time of an automation's failed last run, or null. */
const failedAt = (a: Automation): string | null => (lastRunFailed(a) ? a.lastRunAt : null);

/**
 * A template's signal from the automations the backend answered. `join`
 * makes one result of the switched-on jobs' results, newest first; by
 * default the newest alone.
 */
function jobSignal<R extends { checkedAt: string }>(
  automations: readonly Automation[],
  templateId: string,
  resultOf: (a: Automation) => R | undefined,
  join: (results: R[]) => R = (results) => results[0]
): JobSignal<R> {
  const deployed = automations.filter((a) => a.templateId === templateId);
  if (deployed.length === 0) return { state: "notSetUp" };
  const active = deployed.filter(isActive);
  if (active.length === 0) return { state: "off", link: `/automations/${deployed[0].id}` };
  const withResult = active.flatMap((a) => {
    const result = resultOf(a);
    return result ? [{ a, result }] : [];
  });
  // Newest first; ISO times of one format compare as strings.
  withResult.sort((x, y) => y.result.checkedAt.localeCompare(x.result.checkedAt));
  const newest = withResult[0];
  if (!newest) return { state: "neverRan", failedAt: active.map(failedAt).find((t) => t !== null) ?? null };
  return {
    state: "ran",
    result: join(withResult.map((x) => x.result)),
    intervalMs: scheduleInterval(newest.a.schedule),
    failedAt: failedAt(newest.a),
  };
}

/** The scheduled drift check's state: the newest result among the switched-on drift reports (decision 8). */
export function driftSignal(automations: readonly Automation[]): DriftSignal {
  return jobSignal(automations, DRIFT_TEMPLATE_ID, (a) => a.driftResult);
}

/**
 * The T0 Rights Watch's state (spec t0-rights-watch, decisions 13-15): the
 * switched-on watches' new holders joined, each holder (right + holder +
 * path) once with its newest "found at", newest first; the newest check time,
 * whose job gives the interval; every path any of them could not read.
 */
export function t0WatchSignal(automations: readonly Automation[]): T0WatchSignal {
  return jobSignal(automations, T0_WATCH_TEMPLATE_ID, (a) => a.t0WatchResult, (results) => {
    const byKey = new Map<string, T0HolderEntry>();
    for (const e of results.flatMap((r) => r.entries)) {
      const known = byKey.get(e.key);
      if (!known || e.foundAt > known.foundAt) byKey.set(e.key, e);
    }
    return {
      checkedAt: results[0].checkedAt,
      entries: [...byKey.values()].sort((a, b) => b.foundAt.localeCompare(a.foundAt)),
      unreadable: [...new Set(results.flatMap((r) => r.unreadable))],
    };
  });
}

/** Severity order, worst first; a check never read drifting has none, and no findings either. */
const SEVERITY_ORDER: readonly (DriftSeverity | null)[] = ["critical", "high", "medium", "low", null];

/**
 * The drifted checks of a result (decision 6): every check with a finding,
 * also one carried forward while it could not be read; worst severity first,
 * then the oldest "since".
 */
export function driftedChecks(result: DriftResult): DriftCheckResult[] {
  return result.checks
    .filter((c) => c.findings > 0)
    .sort(
      (a, b) =>
        SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
        (a.since ?? "").localeCompare(b.since ?? "")
    );
}

/** The categories with a check that could not be read in the result's run, each once (decision 11). */
export function unreadableCategories(result: DriftResult): string[] {
  return [...new Set(result.checks.filter((c) => c.unreadable).map((c) => c.categoryName))];
}

/** Whether a result is older than twice its job's interval (decision 11a); a manual job's never is. */
export function driftResultStale(signal: Extract<JobSignal<{ checkedAt: string }>, { state: "ran" }>, now: Date): boolean {
  return signal.intervalMs !== null && now.getTime() - new Date(signal.result.checkedAt).getTime() > 2 * signal.intervalMs;
}
