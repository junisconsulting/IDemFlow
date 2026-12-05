import { Clock } from "lucide-react";
import type { AutomationSchedule } from "@/types/automation";
import { formatDayOfMonth, formatEveryHours, QUARTER_HOURLY_LABEL } from "@/components/automations/ScheduleFields";

interface AutomationScheduleDisplayProps {
  schedule?: AutomationSchedule;
}

/**
 * Formats the hour integer (0-23) as a zero-padded HH:00 string.
 * Admins see "02:00" rather than raw "2".
 */
function formatTime(hour: number): string {
  return `${hour.toString().padStart(2, "0")}:00`;
}

/**
 * Capitalizes the first letter of a weekday name for display.
 * "monday" becomes "Monday".
 */
function capitalizeDay(day: string): string {
  return day.charAt(0).toUpperCase() + day.slice(1);
}

/**
 * Renders a human-readable schedule description for an automation.
 * Never shows cron syntax — identity admins should immediately understand
 * when the next execution will happen without any developer knowledge.
 */
export function AutomationScheduleDisplay({ schedule }: AutomationScheduleDisplayProps) {
  if (!schedule) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
        <Clock className="h-3.5 w-3.5" />
        —
      </span>
    );
  }

  let description: string;

  switch (schedule.frequency) {
    case "quarterHourly":
      description = QUARTER_HOURLY_LABEL;
      break;
    case "hourly":
      description = formatEveryHours(schedule.everyHours);
      break;
    case "daily":
      description = `Daily at ${formatTime(schedule.timeUtc)} UTC`;
      break;
    case "weekly":
      description = schedule.dayOfWeek
        ? `Every ${capitalizeDay(schedule.dayOfWeek)} at ${formatTime(schedule.timeUtc)} UTC`
        : `Weekly at ${formatTime(schedule.timeUtc)} UTC`;
      break;
    case "monthly":
      description = schedule.dayOfMonth
        ? `Monthly on ${formatDayOfMonth(schedule.dayOfMonth)} at ${formatTime(schedule.timeUtc)} UTC`
        : `Monthly at ${formatTime(schedule.timeUtc)} UTC`;
      break;
    case "manual":
      description = "Manual trigger only";
      break;
    default:
      description = "Unknown schedule";
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
      <Clock className="h-3.5 w-3.5" />
      {description}
    </span>
  );
}
