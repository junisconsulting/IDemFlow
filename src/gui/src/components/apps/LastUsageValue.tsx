import { Info } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDate, formatRelativeTime, daysSince } from "@/lib/dateUtils";
import type { AppActivitySummary, SharedSignInWindow } from "@/types/enterpriseApp";

/**
 * The tooltip line under a value that lies in a shared sign-in window: the
 * fact, no verdict. In UTC with its date, as the report writes it, since the
 * date above is local. The count is of report rows, deleted apps included.
 */
function windowText(w: SharedSignInWindow): string {
  const start = new Date(w.start).toISOString();
  const end = new Date(w.end).toISOString();
  return `${w.count} apps in the sign-in report share this sign-in window (${start.slice(0, 10)} ${start.slice(11, 16)}–${end.slice(11, 16)} UTC)`;
}

/**
 * The Last Usage cell of App Registrations and Enterprise Apps for an app
 * with known activity: the newest value, coloured by age (amber after 90
 * days, red after 180), and every sign-in type in the tooltip. An info icon
 * follows the value when that newest value lies in a shared sign-in window,
 * so an admin does not take a burst Microsoft wrote for thousands of apps at
 * once for real use. The value itself stays: it is what every decision uses.
 */
export function LastUsageValue({ activity }: { activity: AppActivitySummary }) {
  const days = daysSince(activity.lastActivityDateTime);
  const newestShared = activity.breakdown[0]?.sharedWindow;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={`inline-flex items-center gap-1 cursor-default text-sm ${
            days !== null && days > 180
              ? "text-red-600 font-medium"
              : days !== null && days > 90
                ? "text-amber-600 font-medium"
                : "text-muted-foreground"
          }`}
        >
          {formatRelativeTime(activity.lastActivityDateTime)}
          {newestShared && (
            <Info
              className="h-3 w-3 shrink-0 text-muted-foreground"
              role="img"
              aria-label="Many service principals share this sign-in time"
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[320px]">
        <p className="font-medium mb-1">{formatDate(activity.lastActivityDateTime)}</p>
        {activity.breakdown.map((b) => (
          <div key={b.type} className="text-xs">
            <p>
              {b.type}: {formatDate(b.lastDateTime)}
            </p>
            {b.sharedWindow && <p className="pl-2 opacity-80">{windowText(b.sharedWindow)}</p>}
          </div>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
