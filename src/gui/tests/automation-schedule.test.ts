/**
 * Characterization tests for computeNextRunAt (automation-schedule.cjs).
 *
 * computeNextRunAt turns an automation's schedule config into the next ISO
 * run timestamp (or null for manual-only automations). The scheduler tick in
 * server.cjs compares this against "now" every 60s, so the exact rollover
 * behavior (today vs tomorrow, this week vs next, month-end overflow) is
 * load-bearing. All tests pin the system clock with fake timers so results
 * are deterministic, and assert the exact ISO string returned.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// CommonJS import — Vitest handles the CJS interop; tests/ is outside tsc -b.
import { computeNextRunAt } from "../automation-schedule.cjs";

/** Expected ISO string for a UTC date, mirroring what the function returns. */
function utcIso(year: number, month: number, day: number, hour: number): string {
  return new Date(Date.UTC(year, month, day, hour, 0, 0, 0)).toISOString();
}

// Reference "now" for most tests: Monday 2026-06-15 10:30:00 UTC.
// (June 2026: the 15th is a Monday; June has 30 days — both facts matter below.)
const MONDAY_JUNE_15 = new Date(Date.UTC(2026, 5, 15, 10, 30, 0, 0));

describe("computeNextRunAt", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MONDAY_JUNE_15);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── manual / unknown frequency: no scheduled run ──
  describe("manual and unknown frequencies", () => {
    it("returns null for manual-only automations", () => {
      expect(computeNextRunAt({ frequency: "manual" })).toBeNull();
    });

    it("returns null for an unknown frequency", () => {
      expect(computeNextRunAt({ frequency: "yearly", timeUtc: 9 })).toBeNull();
    });
  });

  // ── hourly: next full UTC hour that is a multiple of everyHours ──
  // timeUtc is set on purpose in every case: hourly must ignore it.
  describe("hourly", () => {
    /** Pin the clock to 2026-06-15 at the given UTC hour and minute. */
    function at(hour: number, minute: number) {
      vi.setSystemTime(new Date(Date.UTC(2026, 5, 15, hour, minute, 0, 0)));
    }

    it("every hour: next full hour (10:30 → 11:00)", () => {
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 1, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 15, 11),
      );
    });

    it("every hour: strictly after now (exactly 10:00 → 11:00)", () => {
      at(10, 0);
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 1, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 15, 11),
      );
    });

    it("every 4 hours: next multiple of 4 (10:30 → 12:00)", () => {
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 4, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 15, 12),
      );
    });

    it("every 4 hours: exactly on a slot moves to the next one (08:00 → 12:00)", () => {
      at(8, 0);
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 4, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 15, 12),
      );
    });

    it("every 4 hours: crosses midnight (22:30 → next day 00:00)", () => {
      at(22, 30);
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 4, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 16, 0),
      );
    });

    it("every 12 hours: 10:30 → 12:00", () => {
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 12, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 15, 12),
      );
    });

    it("every 12 hours: 13:30 → next day 00:00", () => {
      at(13, 30);
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 12, timeUtc: 9 })).toBe(
        utcIso(2026, 5, 16, 0),
      );
    });

    it("rolls across the year boundary (Dec 31 23:30, every hour → Jan 1 00:00)", () => {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 31, 23, 30, 0, 0)));
      expect(computeNextRunAt({ frequency: "hourly", everyHours: 1, timeUtc: 9 })).toBe(
        utcIso(2027, 0, 1, 0),
      );
    });

    // The picker offers 1, 4 and 12, but the API stores the schedule
    // unvalidated. 13:30 separates the three intervals: 1 → 14:00,
    // 4 → 16:00, 12 → next day 00:00, so only the fallback to 4 passes.
    it.each([3, 0, 24, -4, undefined, null])(
      "invalid everyHours %s falls back to every 4 hours",
      (everyHours) => {
        at(13, 30);
        expect(computeNextRunAt({ frequency: "hourly", everyHours, timeUtc: 9 })).toBe(
          utcIso(2026, 5, 15, 16),
        );
      },
    );
  });

  // ── every 15 minutes: only for a template that allows it (spec drift-signal 13) ──
  describe("quarterHourly", () => {
    const allowed = { allowQuarterHourly: true };
    /** Pin the clock to the given UTC moment. */
    function at(month: number, day: number, hour: number, minute: number, second = 0) {
      vi.setSystemTime(new Date(Date.UTC(2026, month, day, hour, minute, second, 0)));
    }
    const iso = (month: number, day: number, hour: number, minute: number) =>
      new Date(Date.UTC(2026, month, day, hour, minute, 0, 0)).toISOString();

    it("runs at the next quarter hour (10:07:30 → 10:15)", () => {
      at(5, 15, 10, 7, 30);
      expect(computeNextRunAt({ frequency: "quarterHourly", timeUtc: 9 }, allowed)).toBe(iso(5, 15, 10, 15));
    });

    it("runs strictly after now (exactly 10:30 → 10:45)", () => {
      at(5, 15, 10, 30);
      expect(computeNextRunAt({ frequency: "quarterHourly", timeUtc: 9 }, allowed)).toBe(iso(5, 15, 10, 45));
    });

    it("rolls into the next hour and day (23:50 → 00:00 the next day)", () => {
      at(5, 15, 23, 50);
      expect(computeNextRunAt({ frequency: "quarterHourly", timeUtc: 9 }, allowed)).toBe(iso(5, 16, 0, 0));
    });

    it("falls back to every 4 hours on a template that does not allow it", () => {
      at(5, 15, 13, 30);
      expect(computeNextRunAt({ frequency: "quarterHourly", timeUtc: 9 })).toBe(utcIso(2026, 5, 15, 16));
      expect(computeNextRunAt({ frequency: "quarterHourly", timeUtc: 9 }, { allowQuarterHourly: false })).toBe(
        utcIso(2026, 5, 15, 16),
      );
    });
  });

  // ── daily: next occurrence of the configured UTC hour ──
  describe("daily", () => {
    it("schedules later today when the hour is still ahead (now 10:30, target 15:00)", () => {
      expect(computeNextRunAt({ frequency: "daily", timeUtc: 15 })).toBe(
        utcIso(2026, 5, 15, 15),
      );
    });

    it("rolls to tomorrow when the hour already passed today (now 10:30, target 08:00)", () => {
      expect(computeNextRunAt({ frequency: "daily", timeUtc: 8 })).toBe(
        utcIso(2026, 5, 16, 8),
      );
    });

    it("rolls to tomorrow when the hour equals the current hour but minutes passed (10:00 <= 10:30)", () => {
      expect(computeNextRunAt({ frequency: "daily", timeUtc: 10 })).toBe(
        utcIso(2026, 5, 16, 10),
      );
    });
  });

  // ── weekly: next occurrence of the configured weekday + UTC hour ──
  describe("weekly", () => {
    it("schedules today when the target weekday is today and the time is still ahead", () => {
      expect(
        computeNextRunAt({ frequency: "weekly", dayOfWeek: "monday", timeUtc: 15 }),
      ).toBe(utcIso(2026, 5, 15, 15));
    });

    it("rolls a full week when the target weekday is today but the time passed", () => {
      expect(
        computeNextRunAt({ frequency: "weekly", dayOfWeek: "monday", timeUtc: 8 }),
      ).toBe(utcIso(2026, 5, 22, 8));
    });

    it("targets next week when the weekday is earlier in the week (sunday from monday)", () => {
      expect(
        computeNextRunAt({ frequency: "weekly", dayOfWeek: "sunday", timeUtc: 8 }),
      ).toBe(utcIso(2026, 5, 21, 8));
    });

    it("targets this week when the weekday is later in the week (friday from monday)", () => {
      expect(
        computeNextRunAt({ frequency: "weekly", dayOfWeek: "friday", timeUtc: 8 }),
      ).toBe(utcIso(2026, 5, 19, 8));
    });

    it("defaults an unknown dayOfWeek to monday (dayMap fallback ?? 1)", () => {
      expect(
        computeNextRunAt({ frequency: "weekly", dayOfWeek: "funday", timeUtc: 15 }),
      ).toBe(utcIso(2026, 5, 15, 15));
    });
  });

  // ── monthly: configured day-of-month + UTC hour, with overflow handling ──
  describe("monthly", () => {
    it("schedules this month when the day is still ahead", () => {
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 20, timeUtc: 9 }),
      ).toBe(utcIso(2026, 5, 20, 9));
    });

    it("rolls to next month when the day already passed this month", () => {
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 10, timeUtc: 9 }),
      ).toBe(utcIso(2026, 6, 10, 9));
    });

    it("rolls to next month when the day is today but the time passed (09:00 <= 10:30)", () => {
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 15, timeUtc: 9 }),
      ).toBe(utcIso(2026, 6, 15, 9));
    });

    it("defaults a missing dayOfMonth to the 1st", () => {
      // June 1st already passed on June 15th → next run July 1st.
      expect(computeNextRunAt({ frequency: "monthly", timeUtc: 9 })).toBe(
        utcIso(2026, 6, 1, 9),
      );
    });

    // ── month-end clamping ───────────────────────────────────────────────
    // Day 31 means "end of month". Before the fix these rolled FORWARD on
    // overflow, so the run was lost rather than moved: day 31 produced no run
    // at all in a 30-day month, and 29-31 skipped February.
    it("day 31 in a 30-day month runs on the 30th, not next month", () => {
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 31, timeUtc: 9 }),
      ).toBe(utcIso(2026, 5, 30, 9));
    });

    it("day 31 from the last day of March lands on April 30, not May 31", () => {
      // March 31, 10:30 UTC — today's 09:00 slot already passed.
      vi.setSystemTime(new Date(Date.UTC(2026, 2, 31, 10, 30, 0, 0)));
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 31, timeUtc: 9 }),
      ).toBe(utcIso(2026, 3, 30, 9));
    });

    it("day 31 in a common-year February runs on the 28th", () => {
      vi.setSystemTime(new Date(Date.UTC(2026, 1, 1, 10, 30, 0, 0)));
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 31, timeUtc: 9 }),
      ).toBe(utcIso(2026, 1, 28, 9));
    });

    it("day 30 in a leap-year February runs on the 29th", () => {
      // 2028 is a leap year — the clamp must follow the actual month length,
      // not a fixed 28.
      vi.setSystemTime(new Date(Date.UTC(2028, 1, 1, 10, 30, 0, 0)));
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 30, timeUtc: 9 }),
      ).toBe(utcIso(2028, 1, 29, 9));
    });

    it("rolls across the year boundary", () => {
      // December 31 10:30 — the 09:00 slot passed, so next is January 31.
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 31, 10, 30, 0, 0)));
      expect(
        computeNextRunAt({ frequency: "monthly", dayOfMonth: 31, timeUtc: 9 }),
      ).toBe(utcIso(2027, 0, 31, 9));
    });

    it("day 31 resolves to the last day of every month of a year", () => {
      // The "Last day of month" option in the picker stores 31 (see
      // LAST_DAY_OF_MONTH in ScheduleFields.tsx). This is the promise that
      // option makes: no month is skipped and none runs early. 2026 is a
      // common year, so February is 28.
      const lastDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      for (let month = 0; month < 12; month++) {
        // Sit on the 1st at 10:30 so the month's own slot is still ahead.
        vi.setSystemTime(new Date(Date.UTC(2026, month, 1, 10, 30, 0, 0)));
        expect(
          computeNextRunAt({ frequency: "monthly", dayOfMonth: 31, timeUtc: 9 }),
          `month ${month + 1}`,
        ).toBe(utcIso(2026, month, lastDays[month], 9));
      }
    });

    // The picker only offers days 1-28, but POST/PUT /api/automations stores
    // the schedule unvalidated, so a stored automation can carry anything.
    it.each([
      [0, "falls back to the 1st"],
      [99, "clamps to the month's last day"],
      [-5, "falls back to the 1st"],
    ])("out-of-range dayOfMonth %i %s", (dayOfMonth) => {
      const result = computeNextRunAt({
        frequency: "monthly",
        dayOfMonth,
        timeUtc: 9,
      });
      // Whatever the input, the result must be a real future timestamp.
      expect(result).toBe(
        dayOfMonth === 99 ? utcIso(2026, 5, 30, 9) : utcIso(2026, 6, 1, 9),
      );
    });
  });
});
