import { describe, it, expect } from "vitest";
import {
  threshold,
  automate,
  jobsSource,
  driftSignal,
  t0WatchSignal,
  driftedChecks,
  driftResultStale,
  scheduleInterval,
  unreadableCategories,
  type Jobs,
  type JobsRead,
  type Source,
} from "@/lib/dashboard/jobs";
import type { Automation, AutomationTemplateSummary, DriftCheckResult, DriftResult, T0HolderEntry, T0WatchResult } from "@/types/automation";

/** A deployed automation of a template, enabled and in Dry Run unless overridden. */
function automation(templateId: string, overrides: Partial<Automation> = {}): Automation {
  return {
    id: `${templateId}-1`,
    name: templateId,
    description: "",
    templateId,
    status: "enabled",
    tier: "t1",
    executionMode: "dry-run",
    parameters: {},
    lastRunAt: null,
    lastRunStatus: null,
    nextRunAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** A template summary with one parameter and its default. */
function template(id: string, key: string, defaultValue: number | string): AutomationTemplateSummary {
  return {
    id,
    name: `Template ${id}`,
    tier: "t1",
    resourceTypeId: "x",
    requiredPermissions: [],
    parameters: [{ key, label: key, description: "", type: "number", defaultValue }],
  } as AutomationTemplateSummary;
}

const ok = (automations: Automation[], templates: AutomationTemplateSummary[] = []): Source<Jobs> => ({
  state: "ok",
  value: { automations, templates },
});

describe("threshold", () => {
  it("waits while the jobs load, so a tile never shows a number its threshold is about to change", () => {
    expect(threshold({ state: "loading" }, "inactiveApps")).toBeNull();
  });

  it("falls back to the template default when the jobs cannot be read", () => {
    expect(threshold({ state: "refused", reason: "needs IDemFlow Operator" }, "pendingGuests")).toEqual({ days: 28, fromJob: false });
  });

  it("takes the deployed job's parameter", () => {
    const jobs = ok([automation("inactive-guest-cleanup", { parameters: { inactivityThresholdDays: 60 } })]);
    expect(threshold(jobs, "inactiveGuests")).toEqual({ days: 60, fromJob: true });
  });

  it("counts the enabled automation over a disabled one, and the smallest of several enabled", () => {
    const jobs = ok([
      automation("revoke-admin-account-sessions", { id: "a", status: "disabled", parameters: { inactiveDaysThreshold: 3 } }),
      automation("revoke-admin-account-sessions", { id: "b", parameters: { inactiveDaysThreshold: 30 } }),
      automation("revoke-admin-account-sessions", { id: "c", parameters: { inactiveDaysThreshold: "21" } }),
    ]);
    expect(threshold(jobs, "inactiveAdmins")).toEqual({ days: 21, fromJob: true });
  });

  it("takes the largest reminder day of App Credential Expiry", () => {
    const jobs = ok([automation("app-credential-expiry", { parameters: { reminderDays: "7, 45, 14" } })]);
    expect(threshold(jobs, "expiringCredentials")).toEqual({ days: 45, fromJob: true });
  });

  it("uses the catalog's default when no job is deployed, and the built-in one without a catalog entry", () => {
    expect(threshold(ok([], [template("inactive-app-notifications", "inactivityThresholdDays", 120)]), "inactiveApps")).toEqual({
      days: 120,
      fromJob: false,
    });
    expect(threshold(ok([]), "inactiveApps")).toEqual({ days: 90, fromJob: false });
  });

  it("ignores a value below 1, so no link carries :0", () => {
    const jobs = ok([automation("inactive-guest-cleanup", { parameters: { inactivityThresholdDays: 0 } })]);
    expect(threshold(jobs, "inactiveGuests")).toEqual({ days: 90, fromJob: false });
    expect(threshold(ok([], [template("pending-guest-cleanup", "pendingThresholdDays", 0)]), "pendingGuests")).toEqual({ days: 28, fromJob: false });
  });

  it("skips a job whose value holds no number, e.g. an empty reminder list", () => {
    const jobs = ok([automation("app-credential-expiry", { parameters: { reminderDays: "" } })]);
    expect(threshold(jobs, "expiringCredentials")).toEqual({ days: 30, fromJob: false });
  });
});

describe("Automate card (spec dashboard-priorities, decisions 30-33)", () => {
  /** State of App Credential Expiry Notifications for these automations. */
  const stateOf = (automations: Automation[]) => automate({ automations, templates: [] }).jobs[0].state;

  it("lists the nine core jobs in the order of the levels they cover, the drift report third, the T0 Rights Watch fourth", () => {
    expect(automate({ automations: [], templates: [] }).jobs.map((j) => j.templateId)).toEqual([
      "app-credential-expiry",
      "revoke-admin-account-sessions",
      "baseline-drift-report",
      "t0-rights-watch",
      "app-owner-attestation",
      "inactive-guest-cleanup",
      "pending-guest-cleanup",
      "inactive-app-notifications",
      "orphaned-app-cleanup",
    ]);
  });

  it("tells not set up, switched off, Dry Run and Live apart; a failed live run still counts as live", () => {
    expect(stateOf([])).toBe("notSetUp");
    expect(stateOf([automation("app-credential-expiry", { status: "disabled" })])).toBe("off");
    expect(stateOf([automation("app-credential-expiry")])).toBe("dryRun");
    expect(stateOf([automation("app-credential-expiry", { executionMode: "live" })])).toBe("live");
    expect(stateOf([automation("app-credential-expiry", { executionMode: "live", lastRunStatus: "failed" })])).toBe("live");
  });

  it("takes a switched-on live automation over a Dry Run one, and a switched-on Dry Run over a switched-off live one", () => {
    expect(
      stateOf([automation("app-credential-expiry", { id: "a" }), automation("app-credential-expiry", { id: "b", executionMode: "live" })])
    ).toBe("live");
    expect(
      stateOf([
        automation("app-credential-expiry", { id: "a", executionMode: "live", status: "disabled" }),
        automation("app-credential-expiry", { id: "b" }),
      ])
    ).toBe("dryRun");
  });

  it("counts the live jobs and marks the first open one as next, with its deploy page or its automation", () => {
    const card = automate({
      automations: [
        automation("app-credential-expiry", { executionMode: "live" }),
        automation("revoke-admin-account-sessions", { id: "off", status: "disabled" }),
      ],
      templates: [],
    });
    expect(card.live).toBe(1);
    expect(card.next).toMatchObject({ templateId: "revoke-admin-account-sessions", state: "off", link: "/automations/off" });
    expect(card.jobs[2].link).toBe("/automations/templates/baseline-drift-report/deploy");
  });

  it("counts a drift report in Dry Run as open, and has no next job once all nine run live", () => {
    const ids = automate({ automations: [], templates: [] }).jobs.map((j) => j.templateId);
    const allLive = ids.map((id) => automation(id, { executionMode: "live" }));
    expect(automate({ automations: allLive, templates: [] })).toMatchObject({ live: 9, next: null });
    const dryDrift = allLive.map((a) => (a.templateId === "baseline-drift-report" ? { ...a, executionMode: "dry-run" as const } : a));
    expect(automate({ automations: dryDrift, templates: [] })).toMatchObject({ live: 8, next: { templateId: "baseline-drift-report", state: "dryRun" } });
  });
});

describe("drift report signal (spec drift-signal, decisions 8-11a, 17)", () => {
  const result = (checkedAt: string, checks: DriftCheckResult[] = []): DriftResult => ({ checkedAt, checks });
  const drift = (overrides: Partial<Automation> = {}) => automation("baseline-drift-report", overrides);

  it("tells not set up, switched off (opening the job) and never ran apart", () => {
    expect(driftSignal([])).toEqual({ state: "notSetUp" });
    expect(driftSignal([drift({ id: "d", status: "disabled", driftResult: result("2026-11-28T10:00:00Z") })])).toEqual({ state: "off", link: "/automations/d" });
    expect(driftSignal([drift()])).toEqual({ state: "neverRan", failedAt: null });
    expect(driftSignal([drift({ lastRunStatus: "failed", lastRunAt: "2026-11-28T10:00:00Z" })])).toEqual({
      state: "neverRan",
      failedAt: "2026-11-28T10:00:00Z",
    });
  });

  it("takes the newest result among the switched-on jobs, with its interval and its failed last run", () => {
    const signal = driftSignal([
      drift({ id: "off", status: "disabled", driftResult: result("2026-11-28T11:00:00Z") }),
      drift({ id: "a", driftResult: result("2026-11-28T09:00:00Z") }),
      drift({
        id: "b",
        schedule: { frequency: "quarterHourly", timeUtc: 0 },
        driftResult: result("2026-11-28T10:00:00Z"),
        lastRunStatus: "failed",
        lastRunAt: "2026-11-28T10:15:00Z",
      }),
    ]);
    expect(signal).toEqual({ state: "ran", result: result("2026-11-28T10:00:00Z"), intervalMs: 15 * 60_000, failedAt: "2026-11-28T10:15:00Z" });
  });

  it("knows each schedule's interval, an hourly value the picker does not offer as 4 hours", () => {
    const h = 3_600_000;
    expect(scheduleInterval({ frequency: "quarterHourly", timeUtc: 0 })).toBe(h / 4);
    expect(scheduleInterval({ frequency: "hourly", timeUtc: 0, everyHours: 12 })).toBe(12 * h);
    expect(scheduleInterval({ frequency: "hourly", timeUtc: 0 })).toBe(4 * h);
    expect(scheduleInterval({ frequency: "daily", timeUtc: 0 })).toBe(24 * h);
    expect(scheduleInterval({ frequency: "weekly", timeUtc: 0 })).toBe(7 * 24 * h);
    expect(scheduleInterval({ frequency: "monthly", timeUtc: 0 })).toBe(31 * 24 * h);
    expect(scheduleInterval({ frequency: "manual", timeUtc: 0 })).toBeNull();
    expect(scheduleInterval(undefined)).toBeNull();
  });

  it("calls a result stale only past twice its interval", () => {
    const ran = { state: "ran" as const, result: result("2026-11-28T10:00:00Z"), intervalMs: 3_600_000, failedAt: null };
    expect(driftResultStale(ran, new Date("2026-11-28T12:00:00Z"))).toBe(false);
    expect(driftResultStale(ran, new Date("2026-11-28T12:00:01Z"))).toBe(true);
    expect(driftResultStale({ ...ran, intervalMs: null }, new Date("2027-01-01T00:00:00Z"))).toBe(false);
  });

  it("lists drifted checks worst first then oldest, carried ones included, and each unreadable category once", () => {
    const c = (name: string, severity: DriftCheckResult["severity"], since: string | null, extra: Partial<DriftCheckResult> = {}): DriftCheckResult => ({
      categoryId: "x",
      categoryName: "Cat",
      resourceKey: name,
      name,
      severity,
      findings: severity ? 1 : 0,
      since,
      ...extra,
    });
    const r = result("2026-11-28T10:00:00Z", [
      c("medium", "medium", "2026-11-01T00:00:00Z"),
      c("critical-new", "critical", "2026-11-20T00:00:00Z"),
      c("critical-old", "critical", "2026-11-10T00:00:00Z", { unreadable: true }),
      c("never", null, null, { unreadable: true, categoryName: "PIM" }),
      c("never2", null, null, { unreadable: true, categoryName: "PIM" }),
    ]);
    expect(driftedChecks(r).map((x) => x.name)).toEqual(["critical-old", "critical-new", "medium"]);
    expect(unreadableCategories(r)).toEqual(["Cat", "PIM"]);
  });
});

describe("T0 Rights Watch signal (spec t0-rights-watch, decisions 13-15)", () => {
  const entry = (key: string, foundAt: string): T0HolderEntry => ({
    key,
    holder: key,
    holderType: "user",
    right: "Global Administrator",
    path: "Direct",
    grantedBy: null,
    foundAt,
  });
  const result = (checkedAt: string, entries: T0HolderEntry[] = [], unreadable: string[] = []): T0WatchResult => ({ checkedAt, entries, unreadable });
  const watch = (overrides: Partial<Automation> = {}) => automation("t0-rights-watch", overrides);

  it("tells not set up, switched off (opening the job) and never ran apart, as the drift report does", () => {
    expect(t0WatchSignal([])).toEqual({ state: "notSetUp" });
    expect(t0WatchSignal([watch({ id: "w", status: "disabled", t0WatchResult: result("2026-11-28T10:00:00Z") })])).toEqual({ state: "off", link: "/automations/w" });
    expect(t0WatchSignal([watch()])).toEqual({ state: "neverRan", failedAt: null });
    expect(t0WatchSignal([watch({ lastRunStatus: "failed", lastRunAt: "2026-11-28T10:00:00Z" })])).toEqual({
      state: "neverRan",
      failedAt: "2026-11-28T10:00:00Z",
    });
  });

  it("joins the switched-on watches: each holder once with its newest time, newest first, the newest check with its job's interval and failure", () => {
    const signal = t0WatchSignal([
      watch({ id: "off", status: "disabled", t0WatchResult: result("2026-11-28T11:00:00Z", [entry("off", "2026-11-28T11:00:00Z")], ["Off"]) }),
      watch({
        id: "a",
        schedule: { frequency: "daily", timeUtc: 0 },
        t0WatchResult: result("2026-11-28T09:00:00Z", [entry("x", "2026-11-25T00:00:00Z"), entry("y", "2026-11-26T00:00:00Z")], ["Owners"]),
      }),
      watch({
        id: "b",
        schedule: { frequency: "quarterHourly", timeUtc: 0 },
        t0WatchResult: result("2026-11-28T10:00:00Z", [entry("x", "2026-11-27T00:00:00Z")], ["Owners", "PIM for Groups"]),
        lastRunStatus: "failed",
        lastRunAt: "2026-11-28T10:15:00Z",
      }),
    ]);
    expect(signal).toEqual({
      state: "ran",
      result: result("2026-11-28T10:00:00Z", [entry("x", "2026-11-27T00:00:00Z"), entry("y", "2026-11-26T00:00:00Z")], ["Owners", "PIM for Groups"]),
      intervalMs: 15 * 60_000,
      failedAt: "2026-11-28T10:15:00Z",
    });
  });
});

describe("jobsSource", () => {
  const read = (overrides: Partial<JobsRead> = {}): JobsRead => ({
    isLoading: false,
    error: null,
    refused: false,
    templatesLoaded: true,
    templatesError: null,
    automations: [],
    templates: [],
    ...overrides,
  });

  it("loads until both lists answered", () => {
    expect(jobsSource(read({ isLoading: true }))).toEqual({ state: "loading" });
    expect(jobsSource(read({ templatesLoaded: false }))).toEqual({ state: "loading" });
  });

  it("names a backend refusal as refused, so no tile offers Try again for it and thresholds take the defaults", () => {
    const jobs = jobsSource(read({ error: "needs IDemFlow Operator", refused: true }));
    expect(jobs).toEqual({ state: "refused", reason: "needs IDemFlow Operator" });
    expect(threshold(jobs, "inactiveAdmins")).toEqual({ days: 14, fromJob: false });
  });

  it("fails on any other error, and on an unread catalog instead of naming jobs by template id", () => {
    expect(jobsSource(read({ error: "Backend returned 500" }))).toEqual({ state: "failed", reason: "Backend returned 500" });
    expect(jobsSource(read({ templatesError: "Backend returned 500" }))).toEqual({ state: "failed", reason: "Backend returned 500" });
  });

  it("is read once both lists are", () => {
    expect(jobsSource(read())).toEqual({ state: "ok", value: { automations: [], templates: [] } });
  });
});
