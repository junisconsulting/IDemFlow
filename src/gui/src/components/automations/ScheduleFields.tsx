import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ScheduleFrequency, WeekDay } from "@/types/automation";

/** All available weekdays for the weekly schedule selector */
const WEEKDAYS: { value: WeekDay; label: string }[] = [
  { value: "monday", label: "Monday" },
  { value: "tuesday", label: "Tuesday" },
  { value: "wednesday", label: "Wednesday" },
  { value: "thursday", label: "Thursday" },
  { value: "friday", label: "Friday" },
  { value: "saturday", label: "Saturday" },
  { value: "sunday", label: "Sunday" },
];

/** Hour options (0-23) for the schedule time picker */
const HOURS = Array.from({ length: 24 }, (_, i) => ({
  value: i.toString(),
  label: `${i.toString().padStart(2, "0")}:00 UTC`,
}));

/**
 * The stored value that means "run on whatever the month's last day is".
 *
 * 31 is not a sentinel bolted on: computeNextRunAt clamps the configured day
 * to the month's length, so 31 already resolves to the 30th, 29th or 28th as
 * the month allows. Months are not uniform — April, June, September and
 * November have 30 days, February 28 or 29 — so "the last day" cannot be
 * expressed as a fixed number, and this option is the only honest way for an
 * admin to ask for month-end.
 */
export const LAST_DAY_OF_MONTH = 31;

/**
 * Day-of-month options. 1-30 are literal days; 31 is offered as "Last day of
 * month" because that is what the clamp makes it. Days 29 and 30 are kept
 * selectable so a schedule stored through the API stays representable in the
 * picker — they clamp the same way, which the hint below the field explains.
 */
const DAYS_OF_MONTH = [
  ...Array.from({ length: 30 }, (_, i) => ({
    value: (i + 1).toString(),
    label: `Day ${i + 1}`,
  })),
  { value: String(LAST_DAY_OF_MONTH), label: "Last day of month" },
];

/** Intervals offered for hourly schedules; all divide 24, so runs stay aligned. */
const HOUR_INTERVALS = [
  { value: "1", label: "Every hour" },
  { value: "4", label: "Every 4 hours" },
  { value: "12", label: "Every 12 hours" },
];

/**
 * The interval an hourly schedule actually runs at. Mirrors the fallback in
 * computeNextRunAt (automation-schedule.cjs): the API validates nothing, so a
 * stored value other than 1, 4 or 12 runs every 4 hours — and must be shown
 * that way, not as whatever was stored.
 */
export function normalizeEveryHours(everyHours: number | undefined): number {
  return everyHours === 1 || everyHours === 4 || everyHours === 12 ? everyHours : 4;
}

/** Schedule wording for an hourly interval — one phrasing, every display. */
export function formatEveryHours(everyHours: number | undefined): string {
  const n = normalizeEveryHours(everyHours);
  return `${n === 1 ? "Every hour" : `Every ${n} hours`} (UTC-aligned)`;
}

/** Schedule wording for the 15-minute frequency — one phrasing, every display. */
export const QUARTER_HOURLY_LABEL = "Every 15 minutes";

/** Schedule wording for a stored dayOfMonth — one phrasing, every display. */
export function formatDayOfMonth(day: number): string {
  return day >= LAST_DAY_OF_MONTH ? "the last day" : `day ${day}`;
}

interface ScheduleFieldsProps {
  frequency: ScheduleFrequency;
  timeUtc: number;
  /** Falls back to Monday in the picker when not yet chosen. */
  dayOfWeek: WeekDay | undefined;
  /** Falls back to day 1 in the picker when not yet chosen. */
  dayOfMonth: number | undefined;
  /** Falls back to every 4 hours in the picker when not yet chosen. */
  everyHours: number | undefined;
  onFrequencyChange: (value: ScheduleFrequency) => void;
  onTimeUtcChange: (value: number) => void;
  onDayOfWeekChange: (value: WeekDay) => void;
  onDayOfMonthChange: (value: number) => void;
  onEveryHoursChange: (value: number) => void;
  /** The template may run every 15 minutes; the server refuses it for any other. */
  allowQuarterHourly: boolean;
  /** Prefix for element ids so labels stay unique per page. */
  idPrefix: string;
}

/**
 * The canonical schedule form: frequency selector plus the conditional
 * interval / time / day-of-week / day-of-month pickers. One shared component so the
 * automation detail page and the template deploy page present an identical
 * schedule UI — the parent owns the state and
 * surrounding layout.
 */
export function ScheduleFields({
  frequency,
  timeUtc,
  dayOfWeek,
  dayOfMonth,
  everyHours,
  onFrequencyChange,
  onTimeUtcChange,
  onDayOfWeekChange,
  onDayOfMonthChange,
  onEveryHoursChange,
  allowQuarterHourly,
  idPrefix,
}: ScheduleFieldsProps) {
  return (
    <>
      {/* Frequency selector */}
      <div className="grid gap-2 sm:max-w-xs">
        <Label htmlFor={`${idPrefix}-frequency`}>Frequency</Label>
        <Select
          value={frequency}
          onValueChange={(v) => onFrequencyChange(v as ScheduleFrequency)}
        >
          <SelectTrigger id={`${idPrefix}-frequency`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {allowQuarterHourly && <SelectItem value="quarterHourly">{QUARTER_HOURLY_LABEL}</SelectItem>}
            <SelectItem value="hourly">Every few hours</SelectItem>
            <SelectItem value="daily">Daily</SelectItem>
            <SelectItem value="weekly">Weekly</SelectItem>
            <SelectItem value="monthly">Monthly</SelectItem>
            <SelectItem value="manual">Manual only</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Interval — shown only for hourly frequency, in place of the time picker */}
      {frequency === "hourly" && (
        <div className="grid gap-2 sm:max-w-xs">
          <Label htmlFor={`${idPrefix}-every-hours`}>Interval</Label>
          <Select
            value={normalizeEveryHours(everyHours).toString()}
            onValueChange={(v) => onEveryHoursChange(parseInt(v, 10))}
          >
            <SelectTrigger id={`${idPrefix}-every-hours`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HOUR_INTERVALS.map((h) => (
                <SelectItem key={h.value} value={h.value}>
                  {h.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Runs on the full UTC hour, counted from 00:00 UTC.
          </p>
        </div>
      )}

      {frequency === "quarterHourly" && (
        <p className="text-xs text-muted-foreground">
          Runs at :00, :15, :30 and :45 UTC — later when jobs ahead of it run long.
        </p>
      )}

      {/* Time picker — shown for daily, weekly and monthly */}
      {frequency !== "manual" && frequency !== "hourly" && frequency !== "quarterHourly" && (
        <div className="grid gap-2 sm:max-w-xs">
          <Label htmlFor={`${idPrefix}-time`}>Time (UTC)</Label>
          <Select
            value={timeUtc.toString()}
            onValueChange={(v) => onTimeUtcChange(parseInt(v, 10))}
          >
            <SelectTrigger id={`${idPrefix}-time`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HOURS.map((h) => (
                <SelectItem key={h.value} value={h.value}>
                  {h.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Day of week — shown only for weekly frequency */}
      {frequency === "weekly" && (
        <div className="grid gap-2 sm:max-w-xs">
          <Label htmlFor={`${idPrefix}-day-of-week`}>Day of week</Label>
          <Select
            value={dayOfWeek ?? "monday"}
            onValueChange={(v) => onDayOfWeekChange(v as WeekDay)}
          >
            <SelectTrigger id={`${idPrefix}-day-of-week`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WEEKDAYS.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Day of month — shown only for monthly frequency */}
      {frequency === "monthly" && (
        <div className="grid gap-2 sm:max-w-xs">
          <Label htmlFor={`${idPrefix}-day-of-month`}>Day of month</Label>
          <Select
            value={(dayOfMonth ?? 1).toString()}
            onValueChange={(v) => onDayOfMonthChange(parseInt(v, 10))}
          >
            <SelectTrigger id={`${idPrefix}-day-of-month`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DAYS_OF_MONTH.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {(dayOfMonth ?? 1) >= 29 && (dayOfMonth ?? 1) < LAST_DAY_OF_MONTH && (
            <p className="text-xs text-muted-foreground">
              Shorter months run on their last day — February on the 28th (29th
              in a leap year).
            </p>
          )}
        </div>
      )}
    </>
  );
}
