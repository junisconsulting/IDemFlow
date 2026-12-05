/**
 * Schedule computation for the automation scheduler.
 *
 * Extracted from server.cjs so the logic is unit-testable — requiring
 * server.cjs would start the Express listener. server.cjs re-imports
 * computeNextRunAt from here; behavior is unchanged.
 */

/** The last day of month `m` (0-based, overflow allowed) of year `y`: day 0 of the following month */
const lastDayOf = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/**
 * Compute the next scheduled run time based on the automation's schedule.
 * Returns an ISO timestamp or null for manual-only automations.
 * The computation uses the current time as the reference point.
 *
 * `template` is the job's template, or anything carrying its
 * `allowQuarterHourly`: only such a template runs every 15 minutes; a
 * 15-minute schedule stored on any other runs every 4 hours, today's
 * default (spec drift-signal, decision 13).
 */
function computeNextRunAt(schedule, { allowQuarterHourly = false } = {}) {
  if (schedule.frequency === "manual") return null;
  if (schedule.frequency === "quarterHourly" && !allowQuarterHourly) {
    return computeNextRunAt({ frequency: "hourly", everyHours: 4 });
  }

  const now = new Date();

  if (schedule.frequency === "quarterHourly") {
    // The next :00, :15, :30 or :45 UTC strictly after now; minute 60 rolls into the next hour.
    const next = new Date(now);
    next.setUTCMinutes(Math.floor(now.getUTCMinutes() / 15) * 15 + 15, 0, 0);
    return next.toISOString();
  }

  if (schedule.frequency === "hourly") {
    // Runs are aligned to the UTC wall clock, not to "N hours after the last
    // run": every 4 hours means 00, 04, 08, 12, 16 and 20 UTC. That keeps the
    // run times predictable and stable across restarts, skipped ticks and
    // manual runs — the same idea as the fixed UTC hour of the other
    // frequencies. The picker offers 1, 4 and 12 (all divide 24, so the
    // cadence never drifts across midnight), but the API validates nothing,
    // so any other stored value falls back to 4.
    const everyHours = [1, 4, 12].includes(schedule.everyHours)
      ? schedule.everyHours
      : 4;
    // Next full hour strictly after now, then forward to the next multiple.
    const next = new Date(Date.UTC(
      now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(),
      now.getUTCHours() + 1, 0, 0, 0
    ));
    const hoursToAdd = (everyHours - (next.getUTCHours() % everyHours)) % everyHours;
    next.setUTCHours(next.getUTCHours() + hoursToAdd);
    return next.toISOString();
  }

  if (schedule.frequency === "daily") {
    // Next occurrence of the configured UTC hour
    const next = new Date(Date.UTC(
      now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(),
      schedule.timeUtc, 0, 0, 0
    ));
    // If that time already passed today, move to tomorrow
    if (next <= now) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    return next.toISOString();
  }

  if (schedule.frequency === "weekly") {
    const dayMap = {
      sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
      thursday: 4, friday: 5, saturday: 6,
    };
    const targetDay = dayMap[schedule.dayOfWeek] ?? 1;
    const next = new Date(Date.UTC(
      now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(),
      schedule.timeUtc, 0, 0, 0
    ));
    // Calculate days until the target weekday
    let daysUntil = targetDay - next.getUTCDay();
    if (daysUntil < 0) daysUntil += 7;
    if (daysUntil === 0 && next <= now) daysUntil = 7;
    next.setUTCDate(next.getUTCDate() + daysUntil);
    return next.toISOString();
  }

  if (schedule.frequency === "monthly") {
    // An admin asking for the 31st means "end of month", so a short month
    // runs on its last day. The previous version rolled forward on overflow
    // instead, which meant day 31 produced NO run in any 30-day month and
    // days 29-31 skipped February entirely — the run was silently lost, not
    // moved. The picker only offers 1-28, but the API validates nothing, so
    // a stored automation can carry any value, including 0 or 99.
    const requested = Math.min(
      Math.max(Math.trunc(Number(schedule.dayOfMonth) || 1), 1),
      31
    );
    const at = (y, m) =>
      new Date(Date.UTC(
        y, m, Math.min(requested, lastDayOf(y, m)),
        schedule.timeUtc, 0, 0, 0
      ));

    // Month overflow is intentional: Date.UTC(y, 12, …) is January of y+1.
    const thisMonth = at(now.getUTCFullYear(), now.getUTCMonth());
    const next =
      thisMonth <= now
        ? at(now.getUTCFullYear(), now.getUTCMonth() + 1)
        : thisMonth;
    return next.toISOString();
  }

  return null;
}

/**
 * A "YYYY-MM-DD" date plus whole months, on the same day of the month — or
 * on that month's last day when it is shorter (Aug 31 + 6 → Feb 28/29), the
 * end-of-month rule of the monthly schedule above. App Owner Attestation
 * dates its next campaign with it.
 */
function addMonthsClamped(date, months) {
  const [y, m, d] = date.split("-").map(Number);
  const t = m - 1 + months;
  return new Date(Date.UTC(y, t, Math.min(d, lastDayOf(y, t)))).toISOString().slice(0, 10);
}

module.exports = { computeNextRunAt, addMonthsClamped };
