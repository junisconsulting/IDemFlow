import { CalendarClock } from "lucide-react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useSettings } from "@/contexts/SettingsContext";

/**
 * Tells the admin that the scheduler's master switch is off, so no job runs
 * on its schedule: the scheduler then only moves "Next run" forward and
 * records nothing, which otherwise reads as a job that should have run.
 * Renders nothing until the settings are read: unknown is never "off".
 */
export function SchedulerOffNotice() {
  const { settings, configHold } = useSettings();
  if (configHold || settings.schedulerEnabled) return null;

  return (
    <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      <CalendarClock className="h-4 w-4" />
      <AlertTitle>Scheduled runs are off</AlertTitle>
      <AlertDescription>
        {/* Single <p>: AlertDescription is a grid, so loose text runs would each take a row. */}
        <p>
          No job runs on its schedule, so &quot;Next run&quot; only moves forward. Only{" "}
          <span className="font-medium">Run Now</span> works. An IDemFlow admin turns scheduled
          runs on in{" "}
          <Link to="/settings" className="font-medium underline underline-offset-2">
            Settings → Connection
          </Link>
          .
        </p>
      </AlertDescription>
    </Alert>
  );
}
