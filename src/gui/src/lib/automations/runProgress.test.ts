import { describe, expect, it } from "vitest";
import { POLL_IDLE_MS, POLL_RUNNING_MS, STALL_MS, pollInterval, runningSince, stalledSince } from "./runProgress";
import type { Automation } from "@/types/automation";

const START = "2026-11-30T13:42:00.000Z";
const at = (ms: number) => Date.parse(START) + ms;

describe("runProgress (run progress spec 1, 5, 8)", () => {
  it("says since when a run goes, in whole minutes", () => {
    expect(runningSince(START, at(30_000))).toMatch(/^Running since .+ \(<1 min\)$/);
    expect(runningSince(START, at(6 * 60_000 + 59_000))).toMatch(/\(6 min\)$/);
  });

  it("calls a run stalled once its step has not changed for ten minutes", () => {
    const run = { startedAt: START, stepSince: START, step: "Drawing illustration 1 of 7: Home" };
    expect(stalledSince(run, at(STALL_MS - 1))).toBeNull();
    expect(stalledSince(run, at(STALL_MS))).not.toBeNull();
    // A new step starts the clock again.
    expect(stalledSince({ ...run, stepSince: new Date(at(STALL_MS)).toISOString() }, at(STALL_MS + 1000))).toBeNull();
  });

  it("re-reads every 5 seconds while a job runs, else every minute", () => {
    const job = (status: Automation["status"]) => ({ status }) as Automation;
    expect(pollInterval([job("enabled"), job("running")])).toBe(POLL_RUNNING_MS);
    expect(pollInterval([job("enabled")])).toBe(POLL_IDLE_MS);
  });
});
