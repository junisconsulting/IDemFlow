/**
 * How the jobs pages describe a run in progress (run progress spec 1, 5, 8):
 * the "Running since" line, the stall rule and how often to re-read the jobs.
 * Pure, so the rules are unit-tested; the pages only render them.
 */
import { formatDateTime } from "@/lib/dateUtils";
import type { Automation } from "@/types/automation";

/** A step (or a run without steps) unchanged this long counts as stalled. */
export const STALL_MS = 10 * 60 * 1000;

/** Re-read every 5 seconds while a job on the page runs, else every minute, so a scheduled start shows too. */
export const POLL_RUNNING_MS = 5_000;
export const POLL_IDLE_MS = 60_000;

/** "Running since Nov 30, 2026, 13:42 (6 min)": elapsed in whole minutes, "<1 min" before the first. */
export function runningSince(startedAt: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(startedAt)) / 60_000);
  return `Running since ${formatDateTime(startedAt)} (${minutes < 1 ? "<1" : minutes} min)`;
}

/**
 * Since when the run has made no visible progress, when that is at least
 * STALL_MS ago; otherwise null.
 * shortcut: compares the server's timestamps with the browser's clock, so a clock minutes off shifts the hint; serve the server's time with the jobs if that bites.
 */
export function stalledSince(run: NonNullable<Automation["currentRun"]>, now: number): string | null {
  return now - Date.parse(run.stepSince) < STALL_MS ? null : formatDateTime(run.stepSince);
}

/** How often a page holding these jobs re-reads them. */
export function pollInterval(automations: readonly Automation[]): number {
  return automations.some((a) => a.status === "running") ? POLL_RUNNING_MS : POLL_IDLE_MS;
}
